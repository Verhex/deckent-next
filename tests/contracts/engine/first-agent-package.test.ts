import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_WORK_CLASSES, type TaskGraph } from '#domain/index.js';
import { catalogBuiltinUpstream, openSqliteAgentCatalogStore } from '#adapters/core/agent-catalog-store/index.js';
import { ArtifactError } from '#capabilities/index.js';
import { proposalRunGraph } from '#engine/core/run-proposal/index.js';
import { classifyLaunchRefusal } from '#engine/core/runs/index.js';
import { ErrorRegistry, sha256 } from '#platform/index.js';
import { hubPackageSignatureMessage } from '#engine/core/hub/index.js';
import { AgentCatalogApplication, AgentStandingApplication, configuredWorkClassIds, firstWorkClassId, selectTaskAgents } from '#engine/core/agent-catalog/index.js';
import { builtinAgentPackageSchema, builtinPackageState, decodeHubBundle, encodeHubBundle, selectedHubSkillFiles, skillFilesRefusal } from '#engine/core/hub-client/index.js';
import { signPackage } from '../../../scripts/agent-package.mjs';
import { ai, count, options, person } from '../../fixtures/hub-client.js';
import { configuredAgentSelection } from '#composition/core/agent-catalog/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { firstAgents, firstAgentsRoot, keylessProduct, signedFirstAgents, throwawaySigner } from '../../fixtures/first-agents.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const setup = async (extra: Parameters<typeof firstAgents>[0] = {}) => { const f = await firstAgents(extra); roots.push(f.root); return f; };
const code = (value: string) => expect.objectContaining({ code: value });
const rows = (path: string) => Object.fromEntries(['skill_definitions', 'agent_definitions', 'builtin_package_installs', 'audit_events'].map(table => [table, count(path, table)]));
const graph = (...classes: (string | undefined)[]): TaskGraph => ({ schemaVersion: 4, revision: 1, criterionDefinitions: [], tasks: classes.map((workClass, index) => ({ id: `t${index}`, kind: 'coding',
  ...(workClass ? { workClass } : {}), dependencies: [], acceptanceCriteria: ['exit'], workInput: { schemaVersion: 2, task: 'Correct the order.', scope: { paths: [] }, acceptance: 'Order corrected.' } })) });

type Fixture = Awaited<ReturnType<typeof setup>>;
type Member = { kind: string; id: string; availability: string };
type Sources = { source: { version: string; agents: { agentId: string; persona: string; skills: string[] }[] }; record: { version: string; members: Member[] } };
/** The same sources as a later version, with a changed author persona and bounded-work text (and what `change` does), signed by the same (or another) throwaway key. */
async function nextVersion(f: Fixture, { signer = f.signed.signer, revoked = { keyIds: [], packages: [] }, version = '1.1.0', change, members, ...more }: Parameters<Fixture['at']>[0] & { signer?: Fixture['signed']['signer'];
  revoked?: Fixture['signed']['product']['revoked']; version?: string; change?: (row: Sources) => void; members?: (row: Member) => Member } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-first-agents-')), sources = 'assets/agent-catalog/first-agents', record = 'src/engine/core/hub-client/internal/first-agents.json'; roots.push(root);
  await cp(join(firstAgentsRoot, sources), join(root, sources), { recursive: true }); await mkdir(dirname(join(root, record)), { recursive: true });
  const read = async (path: string) => JSON.parse(await readFile(join(firstAgentsRoot, path), 'utf8')), rows: Sources = { source: await read(`${sources}/source.json`), record: await read(record) };
  rows.source.version = rows.record.version = version; rows.source.agents[0]!.persona += ' Second edition.'; change?.(rows);
  await writeFile(join(root, sources, 'source.json'), JSON.stringify(rows.source)); await writeFile(join(root, record), JSON.stringify(rows.record));
  await writeFile(join(root, sources, 'skills/bounded-work/SKILL.md'), `${await readFile(join(sources, 'skills/bounded-work/SKILL.md'), 'utf8')}\nSecond edition.\n`);
  const next = await signedFirstAgents(signer, root), product = { ...next.product, version, revoked, members: (rows.record.members as never as typeof next.product.members).map(row => members ? members(row) as typeof row : row) };
  return f.at({ product, readPackage: async () => next.bytes, ...more });
}
const author = { schemaVersion: 1, scopeId: 's', agentId: 'deckent-author' };

describe('what this build offers', () => {
  it('has no publisher key: unavailable, and neither an inspection nor a decision opens the ledger', async () => {
    const f = await setup(), app = f.at({ product: keylessProduct, openStore: async () => { throw new Error('ledger opened'); } }), command = await f.command('c');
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
  it.skipIf(process.platform === 'win32').each(['removed', 'cut short', 'altered'])('says that the kept copy was %s, and a person puts the same signed bytes back without a new revision or ledger row', async how => {
    const f = await setup(); await f.trust(); const first = await f.command('install'); expect(await f.app.install(first)).toMatchObject({ state: 'installed', storedCopy: 'present', previewDigest: null });
    const store = await f.deps.openStore('read');
    try {
      const { bundle } = (await store.builtinInstalls('s'))[0]!, path = join(f.root, 'artifacts', sha256('s'), bundle.digest), before = rows(f.path), { seal } = (await selectTaskAgents(graph(undefined), undefined, 's', store)).get('t0')!;
      const good = await readFile(path); if (how === 'removed') await unlink(path); else await writeFile(path, how === 'altered' ? Buffer.alloc(good.length, 32) : good.subarray(0, 9));
      await expect(selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)).rejects.toThrow();
      const repair = await f.command('repair'); expect(await f.app.inspect('s')).toMatchObject({ state: 'installed', storedCopy: 'damaged', previewDigest: repair.previewDigest }); expect(repair.previewDigest).not.toBe(first.previewDigest);
      await expect(f.app.install({ ...repair, previewDigest: 'c'.repeat(64) })).rejects.toThrow(code('HUB_INSTALL_CONFLICT'));
      const denied = f.at({ catalog: { ...f.catalog, authorize: async (action: string) => { if (action === 'import') throw new Error('denied'); return { revision: 'p', ruleId: 'r' }; } } }); await expect(denied.install(repair)).rejects.toThrow('denied');
      expect(await f.app.inspect('s')).toMatchObject({ storedCopy: 'damaged' });
      expect(await f.app.install(repair)).toMatchObject({ state: 'installed', storedCopy: 'present', previewDigest: null });
      expect(await readFile(path)).toEqual(good); expect(rows(f.path)).toEqual(before); expect(await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)).toHaveLength(1);
    } finally { store.close(); }
  });
  it.skipIf(process.platform === 'win32')('a kept copy open to others is neither repaired nor touched; closing it is enough, and another open file stops a repair with the same answer', async () => {
    const f = await setup(), at = f.at({ copyFix: async () => ({ path: '/store/file', mode: '600' }) }); await f.trust(); await f.app.install(await f.command('install')); const store = await f.deps.openStore('read'), { bundle } = (await store.builtinInstalls('s'))[0]!; store.close();
    const path = join(f.root, 'artifacts', sha256('s'), bundle.digest), other = join(f.root, 'artifacts', sha256('s'), 'f'.repeat(64)), unsafe = { state: 'installed', storedCopy: 'unsafe', copyFix: { path: '/store/file', mode: '600' }, previewDigest: null };
    await chmod(path, 0o644); expect(await at.inspect('s')).toMatchObject(unsafe); expect(await at.install({ ...await f.command('repair'), previewDigest: 'a'.repeat(64) })).toMatchObject(unsafe); expect((await stat(path)).mode & 0o777).toBe(0o644);
    await chmod(path, 0o600); expect(await at.inspect('s')).toMatchObject({ storedCopy: 'present' });
    await unlink(path); await writeFile(other, 'x', { mode: 0o644 }); await chmod(other, 0o644); const { previewDigest } = await at.inspect('s'); expect(previewDigest).not.toBeNull();
    expect(await at.install({ scopeId: 's', commandId: 'put', previewDigest })).toMatchObject(unsafe); await chmod(other, 0o600); expect(await at.install({ scopeId: 's', commandId: 'put', previewDigest })).toMatchObject({ storedCopy: 'present' });
  });
  it('a copy over the size limit or behind a refused read is not called damaged and no repair is offered; a job names the same reasons', async () => {
    const f = await setup(); await f.trust(); await f.app.install(await f.command('install')); const store = await f.deps.openStore('read');
    try {
      const seal = [...(await selectTaskAgents(graph(undefined, 'small'), undefined, 's', store)).values()][0]!.seal, hub = { ...store, loadSkill: store.loadSkill.bind(store), skillBundle: store.skillBundle.bind(store), builtinInstalls: async () => [] };
      for (const [error, storedCopy, code] of [[new ArtifactError('ARTIFACT_TOO_LARGE'), 'too-large', 'TOO_LARGE'], [Object.assign(new Error(), { code: 'EACCES' }), 'unsafe', 'UNSAFE'], [new ArtifactError('ARTIFACT_UNSAFE'), 'unsafe', 'UNSAFE'], [new ArtifactError('ARTIFACT_CORRUPT'), 'damaged', 'UNREADABLE']] as const) {
        const artifacts = { ...f.deps.artifacts, read: async () => { throw error; } }, view = await f.at({ artifacts: artifacts as never }).inspect('s');
        expect(view).toMatchObject({ state: 'installed', storedCopy }); expect(view.previewDigest !== null).toBe(storedCopy === 'damaged');
        const refused = await selectedHubSkillFiles(store, artifacts, 's', seal).catch((value: unknown) => value); expect(skillFilesRefusal(refused)).toBe(`HUB_SKILL_COPY_${code}`);
        expect(classifyLaunchRefusal(ErrorRegistry.createError(skillFilesRefusal(refused)))).toMatchObject({ disposition: 'permanent' });
        // Any other Hub package's damaged copy is not sent to the built-in package's repair.
        if (storedCopy === 'damaged') expect(skillFilesRefusal(await selectedHubSkillFiles(hub, artifacts, 's', seal).catch((value: unknown) => value))).toBe('HUB_SKILL_COPY_DAMAGED');
      }
    } finally { store.close(); }
  });
  it('the same version signed again is named as another copy, never as the person\'s own skills and agent', async () => {
    const f = await setup(); await f.trust(); await f.app.install(await f.command('install'));
    const next = await signPackage({ root: firstAgentsRoot, signer: f.signed.signer, name: 'Test publisher', atMs: 200 }) as unknown as typeof f.signed; expect(next.values.manifestDigest).not.toBe(f.signed.product.manifestDigest);
    expect(await f.at({ product: { ...f.signed.product, ...next.values }, readPackage: async () => next.bytes }).inspect('s')).toMatchObject({ state: 'conflict', conflicts: ['copy/deckent/first-agents@1.0.0'] });
  });
  it.skipIf(process.platform === 'win32')('offers no repair when this build holds other signed bytes than the receipt names', async () => {
    const f = await setup(); await f.trust(); await f.app.install(await f.command('install')); const store = await f.deps.openStore('read'), { bundle } = (await store.builtinInstalls('s'))[0]!; store.close();
    await unlink(join(f.root, 'artifacts', sha256('s'), bundle.digest));
    const own = decodeHubBundle(f.signed.bytes), by = { role: 'publisher' as const, signedAtMs: 200 }, signature = { ...by, algorithm: 'ed25519' as const, keyId: f.signed.keyId, value: f.signed.signer.sign(hubPackageSignatureMessage(own.manifest, own.envelope, by)).toString('base64') };
    const again = f.at({ readPackage: async () => encodeHubBundle({ ...own, envelope: { ...own.envelope, signatures: [signature] } }) });
    expect(await again.inspect('s')).toMatchObject({ state: 'installed', storedCopy: 'damaged', previewDigest: null });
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
  it('an agent a person revised is told as withdrawn through the exact skill revision it pins, although the skill has a newer local one', async () => {
    const f = await setup(); await f.trust(); await f.app.install(await f.command('install')); const catalog = new AgentCatalogApplication(f.catalog), query = { schemaVersion: 1, scopeId: 's', agentId: 'deckent-author' };
    const before = await catalog.inspectAgent(query); if (before.status !== 'ok') throw new Error('no agent');
    await catalog.defineAgent({ schemaVersion: 1, scopeId: 's', commandId: 'mine', expectedRevision: 1, agentId: 'deckent-author', content: { ...before.item.content, name: 'Mine' } });
    const { skillId } = before.item.content.skills[0]!;
    await catalog.defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'newer', expectedRevision: 1, skillId, content: { name: 'Newer', text: 'Newer text.' } });
    expect(await catalog.inspectAgent(query)).toMatchObject({ item: { revision: 2 }, upstream: 'clear', withdrawn: false });
    await f.signers.revoke({ schemaVersion: 1, scopeId: 's', commandId: 'revoke', keyId: f.signed.keyId });
    expect(await catalog.inspectSkill({ schemaVersion: 1, scopeId: 's', skillId })).toMatchObject({ item: { revision: 2 }, upstream: 'clear' });
    expect(await catalog.inspectAgent(query)).toMatchObject({ item: { revision: 2 }, upstream: 'clear', withdrawn: true });
    const store = await f.deps.openStore('read'); try { expect((await selectTaskAgents(graph('small'), undefined, 's', store)).size).toBe(0); } finally { store.close(); }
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
    const f = await setup(), newer = await nextVersion(f);
    await f.trust(); const old = await f.command('old');
    await newer.install({ scopeId: 's', commandId: 'new', previewDigest: (await newer.inspect('s')).previewDigest }); const before = rows(f.path);
    await expect(f.app.install(old)).rejects.toThrow(code('HUB_DOWNGRADE_REFUSED')); expect(rows(f.path)).toEqual(before);
    expect(await f.app.inspect('s')).toMatchObject({ state: 'conflict', conflicts: ['package/deckent/first-agents@1.1.0'], installed: { version: '1.1.0' }, previewDigest: null });
  });
});

describe('a later version over the installed one', () => {
  const installed = async () => { const f = await setup(); await f.trust(); await f.app.install(await f.command('install')); return { f, newer: await nextVersion(f), catalog: new AgentCatalogApplication(f.catalog) }; };
  const upgrade = async (app: Fixture['app'], commandId = 'upgrade') => app.install({ scopeId: 's', commandId, previewDigest: (await app.inspect('s')).previewDigest ?? '0'.repeat(64) });
  it('is offered with what changes, then replaces every member together; the earlier receipt, revision and a job frozen on it stay', async () => {
    const { f, newer } = await installed(), store = await f.deps.openStore('read');
    try {
      await new AgentStandingApplication(f.catalog).change({ ...author, commandId: 'promote', action: 'promote', revision: 1, workClass: 'small', expectedStandingRevision: 1, suggestionId: null });
      const pick = async () => (await selectTaskAgents(graph('small'), undefined, 's', store)).get('t0')!.seal, frozen = await pick(), before = rows(f.path), old = await store.standings('s', 'deckent-author', 1);
      const offered = await newer.inspect('s');
      expect(offered).toMatchObject({ state: 'upgrade', installed: { version: '1.0.0', kept: [] }, package: { version: '1.1.0' } }); expect(rows(f.path)).toEqual(before);
      expect(offered.members.map(row => [row.id, row.change])).toEqual([['bounded-work', 'changed'], ['independent-review', 'same'], ['outcome-walk', 'same'], ['deckent-author', 'changed'], ['deckent-reviewer', undefined], ['deckent-walker', undefined]]);
      expect((await upgrade(newer)).state).toBe('installed');
      expect((await store.builtinInstalls('s')).map(row => row.version).sort()).toEqual(['1.0.0', '1.1.0']); expect(await store.retainedArtifacts()).toHaveLength(2);
      expect(await store.standings('s', 'deckent-author', 1)).toEqual(old);
      const next = await pick(); expect([frozen, next].map(row => [row.revision, row.standing])).toEqual([[1, 'active'], [2, 'candidate']]);
      const text = async (seal: typeof frozen) => Buffer.from((await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal))[0]!.bytes).toString();
      expect(await text(frozen)).not.toContain('Second edition.'); expect(await text(next)).toContain('Second edition.');
    } finally { store.close(); }
  });
  it('an upgrade that is cut short writes nothing: the old version goes on, and the same step then finishes', async () => {
    const { f, newer } = await installed(), before = rows(f.path), broken = await nextVersion(f, { openStore: async access => Object.assign(await f.deps.openStore(access), { saveBuiltinInstall: async () => { throw new Error('power lost'); } }) });
    const now = async () => { const store = await f.deps.openStore('read'); try { const agent = await store.loadAgent('s', 'deckent-author'), { seal } = (await selectTaskAgents(graph('small'), undefined, 's', store)).get('t0')!;
      return [agent, await store.loadSkill('s', 'bounded-work'), await store.standings('s', 'deckent-author', 1), await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)]; } finally { store.close(); } }, was = await now();
    await expect(upgrade(broken)).rejects.toThrow('power lost'); expect(rows(f.path)).toEqual(before); expect(await now()).toEqual(was);
    expect(await f.app.inspect('s')).toMatchObject({ state: 'installed', storedCopy: 'present' });
    expect((await upgrade(newer)).state).toBe('installed');
  });
  it.each([['edited', 'edited-agent/deckent-author'], ['edited skill', 'edited-skill/outcome-walk'], ['retired', 'retired-agent/deckent-author']])('what a person %s is named and never written over or brought back, also when it happens after the card was shown', async (how, conflict) => {
    const { f, newer, catalog } = await installed(), shown = (await newer.inspect('s')).previewDigest!, before = await catalog.inspectAgent(author); if (before.status !== 'ok') throw new Error('no agent');
    if (how === 'edited') await catalog.defineAgent({ ...author, commandId: 'mine', expectedRevision: 1, content: { ...before.item.content, name: 'Mine' } });
    else if (how === 'retired') await new AgentStandingApplication(f.catalog).change({ ...author, commandId: 'retire', action: 'retire', revision: 1, workClass: 'small', expectedStandingRevision: 1, suggestionId: null });
    else await catalog.defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'mine', expectedRevision: 1, skillId: 'outcome-walk', content: { name: 'Mine', text: 'My own.' } });
    const kept = rows(f.path);
    expect(await newer.install({ scopeId: 's', commandId: 'late', previewDigest: shown })).toMatchObject({ state: 'conflict', conflicts: [conflict], installed: { version: '1.0.0' }, previewDigest: null }); expect(rows(f.path)).toEqual(kept);
  });
  it('another publisher key, a withdrawn key and a withdrawn new version are refused; the installed version stays', async () => {
    const { f, newer } = await installed(), other = await nextVersion(f, { signer: throwawaySigner() }), before = rows(f.path);
    expect(await upgrade(other)).toMatchObject({ state: 'conflict', conflicts: [`publisher/${f.signed.keyId}`] });
    const withdrawn = await nextVersion(f, { revoked: { keyIds: [], packages: ['deckent/first-agents@1.1.0'] } });
    expect((await upgrade(withdrawn)).state).toBe('revoked'); expect(rows(f.path)).toEqual(before); expect((await f.app.inspect('s')).state).toBe('installed');
    await f.signers.revoke({ schemaVersion: 1, scopeId: 's', commandId: 'revoke', keyId: f.signed.keyId }); const after = rows(f.path);
    expect((await upgrade(newer)).state).toBe('revoked'); expect(rows(f.path)).toEqual(after);
  });
  it('the signed copy an earlier job reads is put back by the new and by the old build, with no revision or receipt and the new version in place', async () => {
    const { f } = await installed(), newer = await nextVersion(f), next = await newer.inspect('s'), store = await f.deps.openStore('read');
    const shipping = (app: Fixture['app']) => { const { deps } = app as unknown as { deps: { product: Fixture['signed']['product']; readPackage: () => Promise<Uint8Array | null> } }; return f.at({ ...deps, readPackage: async (version?: string) => version === '1.0.0' ? f.signed.bytes : deps.readPackage() } as never); };
    try {
      const { seal } = (await selectTaskAgents(graph('small'), undefined, 's', store)).get('t0')!, { bundle } = (await store.builtinInstalls('s'))[0]!, path = join(f.root, 'artifacts', sha256('s'), bundle.digest), ships = shipping(newer);
      // Before the upgrade: the copy can be put back without taking the new version.
      await unlink(path); const offered = await ships.inspect('s'); expect(offered).toMatchObject({ state: 'upgrade', storedCopy: 'damaged', repairOf: { version: '1.0.0' }, previewDigest: next.previewDigest });
      expect(await ships.install({ scopeId: 's', commandId: 'r0', previewDigest: offered.repairDigest })).toMatchObject({ state: 'upgrade', installed: { version: '1.0.0' } }); expect(await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)).toHaveLength(1);
      await upgrade(newer); const before = rows(f.path);
      for (const app of [ships, f.app]) {
        await unlink(path); expect(skillFilesRefusal(await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal).catch((error: unknown) => error))).toBe('HUB_SKILL_COPY_UNREADABLE');
        const shown = await app.inspect('s'); expect(shown).toMatchObject({ storedCopy: 'present', copies: [{ version: '1.1.0', storedCopy: 'present' }, { version: '1.0.0', storedCopy: 'damaged', repairable: true }], repairDigest: expect.any(String), repairOf: { version: '1.0.0', publisher: { keyId: f.signed.keyId } } });
        const done = await app.install({ scopeId: 's', commandId: 'repair', previewDigest: shown.repairDigest }); expect(done.repairDigest).toBeUndefined();
        expect(await readFile(path)).toEqual(Buffer.from(f.signed.bytes)); expect(rows(f.path)).toEqual(before); expect(await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)).toHaveLength(1);
      }
      expect((await ships.inspect('s')).state).toBe('installed'); expect((await store.loadAgent('s', 'deckent-author'))!.revision).toBe(2);
      await unlink(path); const lost = await newer.inspect('s'); expect(lost).toMatchObject({ state: 'installed', storedCopy: 'present', copies: [{ version: '1.1.0' }, { version: '1.0.0', storedCopy: 'damaged' }], previewDigest: null }); expect(lost.repairDigest).toBeUndefined();
    } finally { store.close(); }
  });
  it.skipIf(process.platform === 'win32')('the current copy\'s own trouble is said beside an earlier copy\'s, and a repair that the store refuses says so and changes nothing', async () => {
    const { f } = await installed(), newer = await nextVersion(f), { deps } = newer as unknown as { deps: { readPackage: () => Promise<Uint8Array | null> } };
    await upgrade(newer); const store = await f.deps.openStore('read'), copies = (await store.builtinInstalls('s')).map(row => ({ version: row.version, path: join(f.root, 'artifacts', sha256('s'), row.bundle.digest) })); store.close();
    const ships = f.at({ ...deps, readPackage: async (version?: string) => version === '1.0.0' ? f.signed.bytes : deps.readPackage() }), path = (version: string) => copies.find(row => row.version === version)!.path;
    await unlink(path('1.0.0')); await chmod(path('1.1.0'), 0o644); const before = rows(f.path), shown = await ships.inspect('s');
    expect(shown).toMatchObject({ state: 'installed', storedCopy: 'unsafe', copies: [{ version: '1.1.0', storedCopy: 'unsafe' }, { version: '1.0.0', storedCopy: 'damaged' }], repairDigest: expect.any(String) });
    const failed = await ships.install({ scopeId: 's', commandId: 'r', previewDigest: shown.repairDigest }); expect(failed).toMatchObject({ storedCopy: 'unsafe', copies: [{ storedCopy: 'unsafe' }, { version: '1.0.0', storedCopy: 'unsafe' }] }); expect(failed.repairDigest).toBeUndefined(); expect(rows(f.path)).toEqual(before);
    await chmod(path('1.1.0'), 0o600); const fixed = await ships.install({ scopeId: 's', commandId: 'r', previewDigest: shown.repairDigest }); expect(fixed.copies).toEqual([{ version: '1.1.0', storedCopy: 'present' }, { version: '1.0.0', storedCopy: 'present' }]);
    // The approved copy turns unsafe while its card is open: the answer is what was read after it, never a silent success.
    await unlink(path('1.0.0')); const { repairDigest } = await ships.inspect('s'); await writeFile(path('1.0.0'), f.signed.bytes, { mode: 0o644 }); await chmod(path('1.0.0'), 0o644);
    expect(await ships.install({ scopeId: 's', commandId: 'late', previewDigest: repairDigest })).toMatchObject({ state: 'installed', storedCopy: 'present', copies: [{ storedCopy: 'present' }, { version: '1.0.0', storedCopy: 'unsafe' }] });
  });
  it('a build with another publisher key puts the old copy back and names the key and the withdrawal of that copy, not its own', async () => {
    const { f } = await installed(), signer = throwawaySigner(), other = await nextVersion(f, { signer, revoked: { keyIds: [f.signed.keyId], packages: [] } }), { deps } = other as unknown as { deps: object };
    const store = await f.deps.openStore('read'), { bundle } = (await store.builtinInstalls('s'))[0]!; store.close(); await unlink(join(f.root, 'artifacts', sha256('s'), bundle.digest));
    const ships = f.at({ ...deps, readPackage: async (version?: string) => version === '1.0.0' ? f.signed.bytes : (await (deps as { readPackage: () => Promise<Uint8Array | null> }).readPackage()) }), shown = await ships.inspect('s');
    expect(shown).toMatchObject({ state: 'conflict', package: { publisher: { keyId: signer.keyId } }, repairOf: { version: '1.0.0', publisher: { keyId: f.signed.keyId }, withdrawn: 'key' } });
    expect(await ships.install({ scopeId: 's', commandId: 'r', previewDigest: shown.repairDigest })).toMatchObject({ state: 'conflict', storedCopy: 'present' });
  });
  it.each(['removed', 'waiting'])('an agent that the new version holds as %s takes no new job; its history and frozen jobs stay, and a later version brings it back', async how => {
    const { f } = await installed(), store = await f.deps.openStore('read'), id = 'deckent-author';
    await new AgentStandingApplication(f.catalog).change({ ...author, commandId: 'promote', action: 'promote', revision: 1, workClass: 'small', expectedStandingRevision: 1, suggestionId: null });
    const newer = await nextVersion(f, { change: ({ source, record }) => { if (how === 'waiting') record.members.find(row => row.id === id)!.availability = 'waits-reviewer-step';
      else { source.agents = source.agents.filter(row => row.agentId !== id); record.members = record.members.filter(row => row.id !== id); } } });
    try {
      const pick = async () => (await selectTaskAgents(graph('small'), undefined, 's', store)).get('t0')?.seal, frozen = (await pick())!;
      expect(await newer.inspect('s')).toMatchObject({ state: 'upgrade', left: [{ id, active: ['small'] }] });
      expect(await upgrade(newer)).toMatchObject({ state: 'installed', left: [{ id }] }); expect(await pick()).toBeUndefined();
      expect(await store.loadAgent('s', id)).toMatchObject({ revision: 1 }); expect((await store.standings('s', id, 1)).map(row => row.standing).sort()).toEqual(['active', 'candidate']); expect(await selectedHubSkillFiles(store, f.deps.artifacts, 's', frozen)).toHaveLength(1);
      expect((await upgrade(await nextVersion(f, { version: '1.2.0' }), 'back')).state).toBe('installed'); expect(await pick()).toMatchObject({ revision: 2, standing: 'candidate' });
    } finally { store.close(); }
  });
  it('the card, the conflict check and the write use one list of ready members: a waiting skill is no product record, and is never written over a person\'s text', async () => {
    const { f, catalog } = await installed(), waits = (row: Member) => row.id === 'outcome-walk' ? { ...row, availability: 'waits-walker-step' } : row;
    expect(builtinAgentPackageSchema.safeParse({ ...f.signed.product, members: f.signed.product.members.map(waits) }).success).toBe(false);
    await catalog.defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'mine', expectedRevision: 1, skillId: 'outcome-walk', content: { name: 'Mine', text: 'My own.' } });
    expect((await upgrade(await nextVersion(f, { members: waits }))).state).toBe('installed');
    expect(await catalog.inspectSkill({ schemaVersion: 1, scopeId: 's', skillId: 'outcome-walk' })).toMatchObject({ item: { revision: 2, content: { text: 'My own.' } } });
  });
  it('an active agent starts again as a candidate although the new version gives it no skill, and the card names what is lost; a promotion after the card needs a new one', async () => {
    const { f } = await installed(), newer = await nextVersion(f, { change: ({ source }) => { source.agents[0]!.skills = []; } }), early = (await newer.inspect('s')).previewDigest;
    await new AgentStandingApplication(f.catalog).change({ ...author, commandId: 'promote', action: 'promote', revision: 1, workClass: 'small', expectedStandingRevision: 1, suggestionId: null });
    await expect(newer.install({ scopeId: 's', commandId: 'early', previewDigest: early })).rejects.toThrow(code('HUB_INSTALL_CONFLICT'));
    expect((await newer.inspect('s')).members.find(row => row.id === 'deckent-author')).toMatchObject({ active: ['small'] }); await upgrade(newer);
    const store = await f.deps.openStore('read'); try { expect((await store.standings('s', 'deckent-author', 2)).map(row => row.standing)).toEqual(['candidate', 'candidate']); } finally { store.close(); }
  });
  it('two upgrades at once leave one new version', async () => {
    const { f, newer } = await installed(), { previewDigest } = await newer.inspect('s'), ends = await Promise.allSettled(['a', 'b'].map(commandId => newer.install({ scopeId: 's', commandId, previewDigest })));
    expect(ends.some(end => end.status === 'fulfilled' && end.value.state === 'installed')).toBe(true); expect(rows(f.path)).toMatchObject({ skill_definitions: 3, agent_definitions: 1, builtin_package_installs: 2 }); expect((await newer.inspect('s')).state).toBe('installed');
  });
  it('one job takes all its agents from one version, also when an upgrade lands between two of its tasks', async () => {
    const { f, newer } = await installed(); let landed = false;
    // The configured selection itself, with the upgrade let in between its reads of the two work classes.
    const probe = openSqliteAgentCatalogStore(f.path, options, f.integrity, 'read'), reads = Object.getPrototypeOf(probe) as { eligibleAgents(...args: unknown[]): Promise<unknown> }, real = reads.eligibleAgents; probe.close();
    const between = vi.spyOn(reads, 'eligibleAgents').mockImplementation(async function (this: unknown, ...args: unknown[]) { if (args[1] === 'feature' && !landed) { landed = true; await upgrade(newer); } return real.apply(this, args); });
    const select = configuredAgentSelection(async () => f.path, options, f.integrity), picked = async () => [...(await select(graph('small', 'feature'), fixtureDockerRegistry(['coding']), 's')).values()].map(row => row.seal.revision);
    expect(await picked()).toEqual([1, 1]); expect(landed).toBe(true); expect(await picked()).toEqual([2, 2]); between.mockRestore();
  });
});

it('the first work kind decides the first class an example shows', () => {
  expect(firstWorkClassId(undefined)).toBe('feature'); expect(configuredWorkClassIds(undefined)[0]).toBe('feature');
  expect(firstWorkClassId({ broken: true })).toBeNull(); expect(configuredWorkClassIds({ broken: true })).toContain('small');
});
it('two runs never share a publisher key', () => { expect(throwawaySigner().keyId).not.toBe(throwawaySigner().keyId); });

it('selects the signed reviewer and its pinned skill when the product record marks the step ready', async () => {
  const f = await setup(), product = builtinAgentPackageSchema.parse({ ...f.signed.product,
    members: f.signed.product.members.map(row => row.id === 'deckent-reviewer' ? { ...row, availability: 'ready' } : row) });
  const app = f.at({ product, catalog: { ...f.catalog, workClassIds: async () => configuredWorkClassIds(undefined) } });
  const command = async (commandId: string) => ({ scopeId: 's', commandId, previewDigest: (await app.inspect('s')).previewDigest });
  expect((await app.trust(await command('trust'))).state).toBe('ready');
  expect((await app.install(await command('install'))).state).toBe('installed');
  const store = await f.deps.openStore('read');
  try {
    const source = graph('small').tasks[0]!;
    const plan = proposalRunGraph({ schemaVersion: 4, revision: 1, tasks: [{ ...source, workInput: { ...source.workInput!, scope: { paths: ['order.txt'] } } }],
      criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] }, true);
    const selected = await selectTaskAgents(plan, REVIEW_WORK_CLASSES, 's', store);
    expect(selected.get(source.id)?.seal.agentId).toBe('deckent-author');
    expect(selected.get(plan.tasks[1]!.id)?.seal).toMatchObject({ agentId: 'deckent-reviewer', skills: [{ skillId: 'independent-review' }] });
  } finally { store.close(); }
});
