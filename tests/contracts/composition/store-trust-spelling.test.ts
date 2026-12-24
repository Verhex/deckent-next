import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as platform from '#platform/index.js';
import * as composition from '#composition/core/root/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { startBackupSchedule } from '#composition/core/backup/index.js';
import { attach, installation, PHRASE, refusal, renamed, STORE, storeUpgradeCase, type Installation } from '../support/store-upgrade.js';
import { reference, RUNTIME } from '../support/store-journeys.js';
import { cli, succeed } from '../support/store-person.js';

// One global folder and every ordinary way to write it. The receipt and the machine record name the folder itself, so whoever decided under one
// spelling is answered under every other one.
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
storeUpgradeCase();
const above = async (f: Installation) => { await symlink(f.base, join(f.base, 'above')).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; }); return join(f.base, 'above/global'); };
const SPELLINGS = { plain: async (f: Installation) => f.global, 'a trailing /': async (f: Installation) => f.global + '/', 'a link above it': above, 'a link above it and a trailing /': async (f: Installation) => await above(f) + '/' } as const;
type Spelling = keyof typeof SPELLINGS;
const spell = async (f: Installation, how: Spelling) => renamed(f, await SPELLINGS[how](f)), all = Object.keys(SPELLINGS) as Spelling[];
const ADOPT = ['secret', 'store', 'adopt', '--scope', 'scope'], records = (f: Installation) => readdir(join(f.machine, '.deckent-trust'));

describe.skipIf(process.platform !== 'linux')('the encrypted store under another spelling of its global folder', () => {
  it.each(all)('%s: adopt, list, set, doctor, $DECK, the daily backup and the service open the one store', async how => {
    const f = await spell(await installation({ files: 'pair', ledger: 'new', backup: 'off' }), how);
    await reference(f, STORE); await expect(f.start(RUNTIME)).rejects.toMatchObject(refusal('unadopted'));
    await succeed(f, ADOPT);
    // The bytes of the receipt and the name of the record are those of the plain folder.
    expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toEqual({ schemaVersion: 1, root: platform.sha256(f.global) }); expect(await records(f)).toEqual([platform.sha256(f.global)]);
    expect((await succeed(f, ['secret', 'list', '--scope', 'scope'])).text).toContain('BACKUP_PASSPHRASE');
    const service = await f.start();
    // $DECK resolves from the store itself, under every spelling the next process may use.
    for (const [name, value] of [['FROM_ENV', 'env-value'], ['GOAL', 'reached']] as const) await succeed(f, ['secret', 'set', name, '--main', '--scope', 'scope'], { value });
    expect((await cli(f, ['doctor', '--json'])).text).toMatch(/"secretStore":\{[^}]*"status":"ready"/u);
    await f.stop(service);
    for (const other of all) {
      const g = await spell(f, other); expect(await g.review(), other).toBe('current');
      expect(await platform.loadConfig(g.root, { env: g.env, force: true }), other).toMatchObject({ store_journey_probe: { ref: 'env-value' } });
      expect(await (await g.open()).get('GOAL'), other).toBe('reached');
    }
    const path = f.layout.bootstrapConfigPath;
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')) as object, backup: { schedule: 'daily', retention: 3 } })); platform.clearConfigCache();
    const controller = new AbortController(), backups: unknown[] = [];
    await startBackupSchedule(f.root, { env: f.env }, controller.signal, { onBackup(event) { backups.push(event); controller.abort(); } });
    expect(backups).toMatchObject([{ status: 'created' }]);
  }, 60_000);
  it.each(all)('%s: a required backup of the old ledger opens the adopted store before the upgrade', async how => {
    const f = await spell(await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }), how);
    await succeed(f, ADOPT); await f.stop(await f.start());
    expect(await readdir(join(f.layout.root, 'state/backups/recovery'))).toHaveLength(1); expect(await f.waiting()).toBe(0); expect(await f.decisions()).toEqual(['upgrade']);
  });
  it.each(all.slice(1))('%s: an attached project, a second installation and start-empty work on the same record', async how => {
    // The installer itself refuses a link above the folder, so the project is attached before the folder gets its other name.
    const plain = await installation({ files: 'pair', ledger: 'new' }), project = await attach(plain), f = await spell(plain, how), attached = renamed(project, f.env['DECKENT_GLOBAL_HOME']!);
    expect(await f.review()).toBe('accepted'); expect(await attached.review()).toBe('current'); expect(await (await attached.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    const second = await installation({ files: 'pair', ledger: 'new', beside: f }); expect(await second.review()).toBe('accepted'); expect(second.seen[0]).toMatchObject({ join: true });
    expect(await records(f)).toHaveLength(1);
    const lone = await spell(await installation({ files: 'pair', ledger: 'new' }), how); await lone.review(); await writeFile(lone.journal, '{}');
    await succeed(lone, ['secret', 'store', 'start-empty', '--scope', 'scope']); expect(await (await lone.open()).listNames()).toEqual([]);
  }, 60_000);
  it('a data folder written with a trailing / keeps its store', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), path = f.layout.bootstrapConfigPath, config = JSON.parse(await readFile(path, 'utf8')) as object;
    await writeFile(path, JSON.stringify({ ...config, layout: { root: f.data + '/' } }));
    expect(await f.review()).toBe('accepted'); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    await writeFile(path, JSON.stringify(config)); expect(await f.review()).toBe('current');
  });
  it('an account home below a link keeps its record in the home itself', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), made = vi.mocked(adapters.machineStoreTrust).getMockImplementation()!; await above(f);
    const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js'), { observeMachine } = await import('#adapters/core/secret-store/index.js');
    vi.mocked(adapters.machineStoreTrust).mockImplementation(site => machineStoreTrust(site, { home: join(f.base, 'above/machine'), async unsafeStoreDirectory() { return null; },
      async observe(at) { return { device: '1', machine: (await observeMachine(at)).machineDigest, disk: platform.sha256(at.layout.root), store: 'c'.repeat(64), mounts: await readFile('/proc/self/mountinfo', 'utf8') }; } }));
    expect(await f.review()).toBe('accepted'); vi.mocked(adapters.machineStoreTrust).mockImplementation(made); expect(await f.review()).toBe('current');
  });
  it.each(all.slice(1))('%s: the installer reserves the new folder under its physical name', async how => {
    const f = await installation({ files: 'none', ledger: 'new' }), env = { ...f.env, DECKENT_GLOBAL_HOME: await SPELLINGS[how](f) };
    await rm(f.global, { recursive: true }); await rm(f.receipt, { force: true }); await mkdir(join(f.layout.root, 'installation-identity'), { recursive: true });
    const { reserveInitialStore } = await import('#composition/core/installation/internal/secret-default.js');
    const { installationId } = JSON.parse(await readFile(join(f.layout.root, 'installation-identity/identity.json'), 'utf8').catch(() => '{"installationId":"00000000-0000-4000-8000-000000000001"}')) as { installationId: string };
    await reserveInitialStore(f.root, f.layout, { env }, undefined as never)(installationId);
    expect(await records(f)).toEqual([platform.sha256(f.global)]); expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ root: platform.sha256(f.global) }); expect((await stat(f.global)).isDirectory()).toBe(true);
  });
});

/** Two global folders of one account; the service of the installation runs on `b`, the person's terminal on `a`. */
describe.skipIf(process.platform !== 'linux')('a store decision while the service runs on another global folder', () => {
  const tree = async (dir: string): Promise<string[]> => (await Promise.all((await readdir(dir, { withFileTypes: true }).catch(() => [])).map(async entry => entry.isDirectory()
    ? [entry.name + '/', ...(await tree(join(dir, entry.name))).map(name => entry.name + '/' + name)] : [entry.name + ' ' + (await readFile(join(dir, entry.name))).toString('base64')]))).flat().sort();
  const elsewhere = async (files: 'pair' | 'none') => {
    const b = await installation({ files: 'pair', ledger: 'new', store: null }), a = renamed(b, join(b.base, 'other')); await mkdir(join(b.base, 'other'), { mode: 0o700 });
    // `b` still holds an unadopted store of beta.2.2; `a` holds another one, or none.
    if (files === 'pair') for (const name of ['secrets.sealed.json', 'secrets.key']) await writeFile(join(b.base, 'other', name), await readFile(join(b.global, name)), { mode: 0o600 });
    await writeFile(join(b.base, 'other/config.json'), JSON.stringify({ secrets: { store: STORE } }), { mode: 0o600 });
    return { b, a, kept: async () => ({ a: await tree(join(b.base, 'other')), machine: await tree(b.machine), receipt: await readFile(b.receipt, 'utf8').catch(() => null) }) };
  };
  it.each(['pair', 'none'] as const)('no way to decide leaves anything behind (%s)', async files => {
    const { a, b, kept } = await elsewhere(files), service = await b.start(), before = await kept();
    const other = { code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH', params: { client: join(b.base, 'other'), service: b.global } };
    // `default`: `secret set --main` and the /provider window; `selected`: a sign-in and `adopt`.
    for (const intent of ['default', 'selected', 'switch', 'start-empty'] as const) await expect(a.review(true, intent), intent).rejects.toMatchObject(other);
    const set = await cli(a, ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], { value: 'x' });
    expect(set.exit).toBe(78); expect(set.cards).toEqual([]); expect(set.text).toContain('RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH');
    expect(a.seen).toEqual([]); expect(await kept()).toEqual(before);
    // The service's own folder is still free for its decision.
    await writeFile(join(b.global, 'config.json'), JSON.stringify({ secrets: { store: STORE } }), { mode: 0o600 });
    expect(await b.review(true, 'switch')).toBe('accepted'); expect(await (await b.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); await b.stop(service);
  });
  // Nothing runs, or the service of the person's own folder does; while the card is open the installation's service starts on `b`.
  it.each((['default', 'selected', 'switch', 'start-empty'] as const).flatMap(intent => [false, true].map(running => [intent, running] as const)))('%s: a service that starts there while the card is open refuses before anything is recorded (another one ran: %s)', async (intent, running) => {
    const { a, b, kept } = await elsewhere('pair'), own = running ? await a.start() : null, decisions = await a.decisions();
    if (intent === 'start-empty') await writeFile(join(b.base, 'other/secrets.key'), Buffer.alloc(3), { mode: 0o600 });
    const before = await kept(), cards: unknown[] = [];
    await expect(reviewStore(a.root, 'scope', { env: a.env }, async card => { cards.push(card); if (own) await a.stop(own); await b.start(); return true; }, intent))
      .rejects.toMatchObject({ code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH', params: { client: join(b.base, 'other'), service: b.global } });
    expect(cards).toHaveLength(1); expect(await kept()).toEqual(before); expect(await a.decisions()).toEqual(decisions);
  });
  it('a service that starts there after the second look is still seen before the decision is recorded', async () => {
    const { a, b, kept } = await elsewhere('pair'), before = await kept(), decisions = await a.decisions(), look = composition.storeSite; let looks = 0;
    vi.spyOn(composition, 'storeSite').mockImplementation(async (...args) => { if (++looks === 2) await b.start(); return look(...args); });
    await expect(a.review(true, 'default')).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH' });
    expect(looks).toBeGreaterThan(1); expect(await kept()).toEqual(before); expect(await a.decisions()).toEqual(decisions);
  });
  it('without a running service every decision goes on, also the one a required backup waits for', async () => {
    const { a } = await elsewhere('pair'); expect(await a.review(true, 'default')).toBe('accepted');
    const held = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }); expect(await held.review(true, 'default')).toBe('accepted');
  });
});
