import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as principal from '#adapters/core/local-principal/index.js';
import * as platform from '#platform/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { attach, installation, moved, PHRASE, resign, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { cli, succeed, untilStarted } from '../support/store-person.js';
import { ADOPT, EMPTY, save, stateOf } from '../support/store-interruptions.js';
import { JOIN, MOVE } from '../support/store-move.js';
import { legacyEnvelope } from '../support/sealed-codec.js';

// The store decision when the installation itself, or the machine it is placed on, is no longer recognized, and which scopes and projects one decision serves. Real commands; the person approves every card.
const host = vi.hoisted(() => ({ machineId: undefined as string | null | undefined }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id' || host.machineId === undefined) return real.readFile(...args);
    if (host.machineId === null) throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
    return host.machineId;
  }) as typeof real.readFile };
});
storeUpgradeCase();
const bases: string[] = [];
afterEach(async () => { host.machineId = undefined; for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true }); });
const LIST = ['secret', 'list', '--scope', 'scope'], ID = 'c'.repeat(8) + '0123456789abcdef01234567';
const change = async (path: string, edit: (value: Record<string, unknown>) => object) => { await writeFile(path, JSON.stringify(edit(JSON.parse(await readFile(path, 'utf8'))))); platform.clearConfigCache(); };
describe.skipIf(process.platform !== 'linux')('a moved installation whose settings read a name from the store', () => {
  it.each((['first upgrade', 'adopted before'] as const).flatMap(when => (['--keep', '--new'] as const).map(choice => [when, choice] as const)))('%s, %s: the named commands alone open the store and take the required backup', async (when, choice) => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }); await legacyEnvelope(f.global).set('LABEL', 'synthetic-label');
    if (when === 'adopted before') {
      await succeed(f, ADOPT); await f.stop(await f.start());
      const db = new DatabaseSync(f.ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close();
    }
    await change(join(f.global, 'config.json'), value => ({ ...value, projectName: '$DECK:LABEL' }));
    const p = await moved(f);
    // Every command says first what comes first, and none offers to give the store up.
    if (when === 'adopted before') expect((await cli(p, ADOPT, { card: () => 'cancel' })).cards).toEqual([JOIN]);
    for (const args of [['doctor'], ['runtime', 'restart'], LIST, ...when === 'first upgrade' ? [ADOPT] : [], EMPTY, [...save()[0]]]) {
      const stopped = await cli(p, args, { value: 'x' }); expect(stopped.exit, args.join(' ')).not.toBe(0); expect(stopped.cards).toEqual([]);
      expect(stopped.text, args.join(' ')).toContain('deckent init identity ' + choice); expect(stopped.text).not.toContain('start-empty');
    }
    const { service, walked } = await untilStarted(p, {}, choice); expect(walked).toEqual(['init identity ' + choice, 'secret store adopt']);
    expect(p.version()).toBe(CURRENT_LEDGER_VERSION); expect(await readdir(join(p.data, 'state/backups/recovery'))).toHaveLength(when === 'first upgrade' ? 1 : 2);
    expect((await stateOf(p)).owners.map(entry => entry.path)).toEqual(when === 'adopted before' && choice === '--new' ? [f.data, p.data] : [p.data]);
    expect((await platform.loadConfig(p.root, { env: p.env, force: true }) as unknown as { projectName: string }).projectName).toBe('synthetic-label');
    expect(await (await p.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); await p.stop(service);
  }, 120_000);
  it('an attached project whose folder moved is relocated while the store still waits for its decision', async () => {
    vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f); await legacyEnvelope(f.global).set('LABEL', 'synthetic-label');
    await change(join(f.global, 'config.json'), value => ({ ...value, projectName: '$DECK:LABEL' }));
    const root = p.root + '-moved', q = { ...p, root }; await rename(p.root, root); platform.clearConfigCache();
    await succeed(q, ['terminal', 'attach', '--relocate', '--scope', 'attached', '--apply'], { card: () => 'yes' });
    await succeed(q, ['secret', 'store', 'adopt', '--scope', 'attached']); await succeed(q, ['secret', 'list', '--scope', 'attached']);
  });
  it('the health report reads the installation identity and the closed store while a setting waits for that store', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await legacyEnvelope(f.global).set('LABEL', 'synthetic-label');
    await change(join(f.global, 'config.json'), value => ({ ...value, projectName: '$DECK:LABEL' }));
    const report = await cli(f, ['doctor', '--json']), data = JSON.parse(report.text.split('\n').find(line => line.includes('"secretStore"'))!) as { installationBinding: object; secretStore: object };
    expect(data).toMatchObject({ installationBinding: { strength: 'machine' }, secretStore: { code: 'SECRET_STORE_TRUST_REQUIRED', reason: 'unadopted' } });
    expect((await cli(f, ['doctor'])).text).toContain('deckent secret store adopt --scope scope');
  });
});
describe.skipIf(process.platform !== 'linux')('a machine identity that no longer matches the record of a shared store', () => {
  const files = async () => { const base = await mkdtemp(join(tmpdir(), 'deckent-store-identity-')); bases.push(base);
    return Promise.all(['0001', '0002'].map(async name => { const path = join(base, name); await writeFile(path, `site-identity.node-${name}\n`); return path; })); };
  const point = (p: Project, source: string) => change(p.layout.bootstrapConfigPath, value => ({ ...value, installation: { machineIdentity: { source } } }));
  const works = async (p: Project, name: string) => { await (await p.open()).set(name, name + '-value'); expect(await (await p.open()).get(name)).toBe(name + '-value'); expect(await (await p.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); };
  const held = async (f: Installation) => JSON.stringify([(await readdir(f.global)).sort(), await readFile(f.journal, 'utf8'), await readFile(join(f.global, 'secrets.sealed.json'), 'base64')]);
  /** From `p` nothing changes or gives up the store without the person moving it: every text names the other folder, and so does the one card there is.
   * `movable` false: not even that card, because a write is unfinished. */
  const refused = async (p: Project, f: Installation, other: string, movable = true) => {
    const before = await held(f), shown = await cli(p, ADOPT, { card: () => 'cancel' }); expect(shown.cards).toEqual(movable ? [MOVE] : []); if (!movable) expect(shown.text).toContain(other);
    expect((await cli(p, [...save()[0]], { value: 'x', card: () => 'cancel' })).cards).toEqual(shown.cards);
    for (const args of [EMPTY, LIST, ['doctor']]) {
      const stopped = await cli(p, args); expect(stopped.exit === 0, args.join(' ') + '\n' + stopped.text).toBe(false); expect(stopped.cards).toEqual([]);
      for (const part of [other, 'installation.machineIdentity.source', 'deckent secret store adopt --scope scope']) expect(stopped.text, args.join(' ')).toContain(part);
    }
    expect(await held(f)).toBe(before);
  };
  it('another identity file: nothing is set aside, the first installation keeps reading and writing, and the named way joins the second', async () => {
    host.machineId = null; const [one, two] = await files();
    const f = await installation({ files: 'pair', ledger: 'new', identity: one! }), second = await installation({ files: 'pair', ledger: 'new', beside: f, identity: two! }); await succeed(f, ADOPT);
    await refused(second, f, f.data); await works(f, 'FIRST');
    // A write that stopped after its last file: still the signed state, still in use.
    await resign(f, state => { const current = state['current'] as { generation: number }; state['pending'] = { ...current, generation: current.generation + 1 }; });
    await refused(second, f, f.data, false); await works(f, 'AGAIN');
    // One command and one card for the installation's identity and the store.
    await point(second, one!); expect((await cli(second, LIST)).text).toContain('deckent init identity --keep'); expect((await succeed(second, ADOPT)).cards).toEqual([JOIN]); await works(second, 'SECOND');
    expect(await (await second.open()).get('FIRST')).toBe('FIRST-value'); expect(await (await f.open()).get('SECOND')).toBe('SECOND-value');
  }, 120_000);
  it.each([['appears later', null, ID], ['cannot be read for a while', ID, null]] as const)('the machine\'s own identity %s: neither installation can set the store aside, and both open it again', async (_name, then, now) => {
    host.machineId = then; const [one] = await files();
    const f = await installation({ files: 'pair', ledger: 'new', identity: one! }), second = await installation({ files: 'pair', ledger: 'new', beside: f, identity: one! });
    await succeed(f, ADOPT); await succeed(second, ADOPT); host.machineId = now;
    await refused(second, f, f.data); await refused(f, f, second.data);
    host.machineId = then; await works(f, 'FIRST'); await works(second, 'SECOND');
  }, 120_000);
  it.each(['damaged files', 'the other folder is gone'] as const)('%s: starting empty stays the way out', async why => {
    host.machineId = null; const [one, two] = await files();
    const f = await installation({ files: 'pair', ledger: 'new', identity: one! }), second = await installation({ files: 'pair', ledger: 'new', beside: f, identity: two! }); await succeed(f, ADOPT);
    const envelope = join(f.global, 'secrets.sealed.json'), away = f.data + '-away';
    if (why === 'damaged files') await writeFile(envelope, '{}'); else await rename(f.data, away);
    const done = await succeed(second, EMPTY); expect(done.cards).toHaveLength(1); await (await second.open()).set('BACKUP_PASSPHRASE', PHRASE); await works(second, 'SECOND');
    if (why === 'damaged files') return;
    // The folder comes back: its installation is now the one with the other identity, and joins the new store the same way.
    await rename(away, f.data); await refused(f, second as Installation, second.data);
    await point(f, two!); await succeed(f, ['init', 'identity', '--keep']); await succeed(f, ADOPT); expect(await (await f.open()).get('SECOND')).toBe('SECOND-value');
  }, 120_000);
  it('the machine is another one for good: one card moves the store with its keys, and the other installation joins with one of its own', async () => {
    host.machineId = null; const [one] = await files();
    const f = await installation({ files: 'pair', ledger: 'new', identity: one! }), second = await installation({ files: 'pair', ledger: 'new', beside: f, identity: one! });
    await succeed(f, ADOPT); await succeed(second, ADOPT); host.machineId = ID; await refused(second, f, f.data);
    expect((await succeed(second, ADOPT)).cards).toEqual([MOVE]); expect((await succeed(f, ADOPT)).cards).toEqual([JOIN]); await works(f, 'FIRST'); await works(second, 'SECOND');
  }, 120_000);
  it('a computer without any identity, as in many containers: the store stays closed until a file is named, then the named commands open it', async () => {
    host.machineId = null; const [one] = await files(), f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' });
    for (const args of [ADOPT, EMPTY]) { const stopped = await cli(f, args); expect(stopped.exit).not.toBe(0); expect(stopped.cards).toEqual([]); expect(stopped.text).toContain('installation.machineIdentity.source'); }
    await point(f, one!); expect((await cli(f, ADOPT)).text).toContain('deckent init identity --keep'); await succeed(f, ['init', 'identity', '--keep']);
    const { service, walked } = await untilStarted(f); expect(walked).toEqual(['secret store adopt']); await works(f, 'FIRST'); await f.stop(service);
  }, 120_000);
});
describe.skipIf(process.platform !== 'linux')('one decision for one installation', () => {
  it('serves every scope after a decision in any one, while policy still decides per scope', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] }), policy = platform.productResourcePath(f.layout, 'policy');
    await succeed(f, [...ADOPT.slice(0, -1), 'second']);
    // The required backup runs in the service's scope and reads the passphrase the other scope opened.
    const service = await f.start(); expect(f.version()).toBe(CURRENT_LEDGER_VERSION); expect(await f.decisions('second')).toEqual(['upgrade']); expect(await f.decisions('scope')).toEqual([]);
    const document = JSON.parse(await readFile(policy, 'utf8')) as { grants: { resource: { kind: string }; scopes: unknown }[] };
    await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.map(row => row.resource.kind === 'secret' ? { ...row, scopes: ['scope'] } : row) }));
    await succeed(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], { value: 'reached' });
    const denied = await cli(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'second'], { value: 'changed' }); expect(denied.exit, denied.text).not.toBe(0);
    expect(await (await f.open('scope')).get('GOAL')).toBe('reached'); await f.stop(service);
  });
  it('serves an attached project; its waiting audit records reach only its own ledger', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old', backup: 'before-upgrade' });
    await expect(p.start()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await succeed(p, ['secret', 'store', 'adopt', '--scope', 'attached']);
    const first = await f.start(); expect(await f.review()).toBe('current'); expect(await f.decisions()).toEqual([]); expect(await p.waiting()).toBe(1);
    const second = await p.start(); expect(await p.decisions()).toEqual(['upgrade']); expect(await p.waiting()).toBe(0); expect(await f.decisions()).toEqual([]);
    expect((await stateOf(f)).owners).toHaveLength(1); await p.stop(second); await f.stop(first);
  });
  it('an attached project whose source still waits for its own upgrade names that step first; nothing is decided before it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), p = await attach(f, { ledger: 'old', backup: 'before-upgrade' }), db = new DatabaseSync(f.ledger);
    db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close();
    const refused = await cli(p, ['secret', 'store', 'adopt', '--scope', 'attached']); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]);
    expect(refused.text).toContain('first start the service once in the source project folder (deckent runtime restart)');
    const source = await untilStarted(f), own = await untilStarted(p); expect(source.walked).toEqual([]); expect(own.walked).toEqual(['secret store adopt']);
    await f.stop(source.service); await p.stop(own.service);
  });
  it('permitted and refused changes in turn from two scopes, beside the rows of other projects, each reach the ledger once', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade', scopes: ['scope', 'second'] }), policy = platform.productResourcePath(f.layout, 'policy');
    await succeed(f, ADOPT); await succeed(f, ...save('first'));
    const row = (await stateOf(f)).audits!.at(-1)!, foreign = Array.from({ length: 200 }, (_, index) => ({ project: platform.sha256('p' + index % 15), event: { ...row.event, eventId: randomUUID() } }));
    await resign(f, state => { (state['audits'] as unknown[]).push(...foreign); });
    const granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string } }[] };
    for (let turn = 0; turn < 24; turn++) {
      const denied = turn % 3 === 0; if (denied) await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(item => item.resource.kind !== 'secret') }));
      const done = await cli(f, [...save('', turn % 2 ? 'second' : 'scope')[0]], { value: `value-${turn}` });
      expect(done.exit === 0, done.text).toBe(!denied); if (denied) await writeFile(policy, granted);
    }
    await succeed(f, ...save()); const own = (await stateOf(f)).audits!.filter(item => item.project === row.project).map(item => item.event);
    expect(own).toHaveLength(27); expect(own.filter(event => (event.subject as unknown as { decision?: { effect: string } }).decision?.effect === 'deny')).toHaveLength(8);
    const { service, walked } = await untilStarted(f), stored = [...await f.eventIds(), ...await f.eventIds('second')]; expect(walked).toEqual([]);
    for (const event of own) expect(stored.filter(id => id === event.eventId)).toHaveLength(1);
    expect((await stateOf(f)).audits).toEqual(foreign); await f.stop(service);
  }, 120_000);
  it('a second installation joins beside a sign-in of the first and writes; the sign-in binding stays as it was', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }), binding = join(f.global, 'personal-store-binding.v1.json');
    await f.review(); await writeFile(binding, '{"of":"first"}', { mode: 0o600 });
    await resign(f, state => { (state['current'] as { binding: string }).binding = platform.sha256('{"of":"first"}'); });
    expect(await second.review()).toBe('accepted'); await (await second.open()).set('SECOND', 'value');
    expect(await readFile(binding, 'utf8')).toBe('{"of":"first"}'); expect(await (await f.open()).get('SECOND')).toBe('value');
  });
});
