import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import * as platform from '#platform/index.js';
import { startBackupSchedule } from '#composition/core/backup/index.js';
import { prepareProviderSecret } from '#composition/core/model-connect/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { attach, installation, PHRASE, STORE, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { cli, named, succeed, untilStarted } from '../support/store-person.js';

// Every way from beta.2.2 to an open store, walked with the real commands of the real host. After the upgrade nothing
// but a product command, which the closed product itself names, changes any state.
storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
platform.registerConfigSection('store_journey_probe', z.object({ ref: z.string() }).strict(), { optional: true, metadata: {
  descriptionKey: 'config.section', tier: 'core', since: '1.0.0-alpha.1', apply: 'live', binding: { state: 'bound', consumers: ['src/platform/core/config'] } } });

const reference = (f: Pick<Installation, 'global'>, store: string | null) => writeFile(join(f.global, 'config.json'),
  JSON.stringify({ ...store ? { secrets: { store } } : {}, store_journey_probe: { ref: '$DECK:FROM_ENV' } }), { mode: 0o600 });
const ENV = 'core.secret-store.env@1', FILE = 'core.secret-store.file@1', RUNTIME = { FROM_ENV: 'env-value' };

const TRUST = /^(Adopt this|Start this|Join this|Allow the first write|Set the old store)/u, MISSING = /^Switch although some references/u;
const forms = ['single', 'attached', 'two scopes', 'second', 'reinstalled'] as const;
const sources = [['env store', ENV, 'none'], ['env beside an old store', ENV, 'pair'], ['plain file store', FILE, 'pair'], ['no selection', null, 'none'], ['no selection beside an old store', null, 'pair'],
  ['encrypted store', STORE, 'pair'], ['encrypted store never written', STORE, 'none']] as const;
/** The project the person stands in. Its installation has decided nothing; for `second` and `reinstalled` another identity already uses the store. */
async function standing(form: typeof forms[number], store: string | null, held: 'pair' | 'none', ledger: 'old' | 'new', backup: 'off' | 'before-upgrade') {
  const own = { files: held, ledger, backup, store } as const;
  if (form === 'single') { const f = await installation(own); return { f, p: f as Project, scope: 'scope' }; }
  if (form === 'two scopes') { const f = await installation({ ...own, scopes: ['scope', 'second'] }); return { f, p: f as Project, scope: 'second' }; }
  if (form === 'attached') { const f = await installation({ ...own, ledger: 'new', backup: 'off' }); return { f, p: await attach(f, { ledger, backup }), scope: 'attached' }; }
  // The first installation uses the encrypted store; the account's selection is then the one of the cell.
  const f = await installation({ ...own, store: STORE, ledger: 'new', backup: 'off' });
  await succeed(f, ['secret', 'store', 'adopt', '--scope', 'scope']);
  if (form === 'second') return { f, p: await installation({ ...own, beside: f }) as Project, scope: 'scope' };
  await rename(f.data, f.data + '-first'); await rename(join(f.root, '.deckent'), join(f.root, '.deckent-first'));
  return { f, p: await installation({ ...own, beside: f, as: '' }) as Project, scope: 'scope' };
}
describe.skipIf(process.platform !== 'linux')('from beta.2.2 to an open store', () => {
  // Every form with every source; the ledger and backup states rotate so that each form and each source meets all three. DECKENT_TEST_FULL_MATRIX=1 walks every cell.
  const cells = forms.flatMap((form, row) => sources.flatMap(([source, store, held], column) => ([['old', 'before-upgrade'], ['old', 'off'], ['new', 'off']] as const)
    .filter((_, state) => process.env['DECKENT_TEST_FULL_MATRIX'] === '1' || state === (row + column) % 3)
    .map(([ledger, backup]) => [form, source, ledger, backup, store, held] as const)));
  it.each(cells)('%s installation, %s, %s ledger, backup %s: the named commands alone open the store on every surface', async (form, source, ledger, backup, store, held) => {
    const { f, p, scope } = await standing(form, store, held, ledger, backup); await reference(f, store);
    const settings = await readFile(p.layout.bootstrapConfigPath, 'utf8');
    const { service, walked } = await untilStarted(p, RUNTIME);
    // No key is given up on the way: nothing starts empty over a store with keys, and a saved passphrase is never asked for again.
    expect(walked).not.toContain('secret store start-empty'); if (held === 'pair') expect(walked).not.toContain('secret set BACKUP_PASSPHRASE');
    if (process.env['DECKENT_TEST_FULL_MATRIX'] === '1') console.info(`WALK ${JSON.stringify([form, source, ledger, backup, walked])}`);
    expect(p.version()).toBe(CURRENT_LEDGER_VERSION);
    if (backup === 'before-upgrade') expect(await readdir(join(p.layout.root, 'state/backups/recovery'))).toHaveLength(1);
    // The move to the encrypted store, then a key, both in the scope the person works in.
    const move = await succeed(p, ['secret', 'store', '--to', STORE, '--scope', scope], { env: RUNTIME });
    expect(await (await p.open(scope)).get('BACKUP_PASSPHRASE') ?? null).toBe(held === 'pair' || backup === 'before-upgrade' ? PHRASE : null);
    const set = await succeed(p, ['secret', 'set', 'GOAL', '--main', '--scope', scope], { value: 'reached', env: RUNTIME });
    // The trust decision never waits behind a question about what the closed store holds: without an earlier step both cards come, in this order.
    if (store === ENV && walked.length === 0) expect(move.cards).toEqual([expect.stringMatching(TRUST), expect.stringMatching(MISSING)]);
    expect(set.cards.filter(title => !TRUST.test(title))).toEqual([]);
    for (const as of new Set([scope, p.scope])) {
      expect(await (await p.open(as)).get('GOAL')).toBe('reached');
      const provider = await prepareProviderSecret(p.root, as, { env: { ...p.env, ...RUNTIME } }); expect(provider, JSON.stringify(provider)).toMatchObject({ state: 'ready', backend: STORE });
      expect(await p.review(true, 'selected', as)).toBe('current');
    }
    // The first installation keeps its access; an attached project never became an installation of its own.
    if (form === 'attached' || form === 'second') expect(await (await f.open()).get('GOAL')).toBe('reached');
    const owners = (JSON.parse(await readFile(p.journal, 'utf8')) as { state: { owners: unknown[]; audits: unknown[] } }).state;
    expect(owners.owners).toHaveLength(form === 'second' ? 2 : 1); expect(owners.audits ?? []).toEqual([]);
    await succeed(p, ['secret', 'set', 'BACKUP_PASSPHRASE', '--main', '--scope', scope], { value: PHRASE, env: RUNTIME });
    await p.stop(service); expect(await readFile(p.layout.bootstrapConfigPath, 'utf8')).toBe(settings);
    // The scheduled backup of the running service reads the same store in the service's own scope.
    await writeFile(p.layout.bootstrapConfigPath, JSON.stringify({ ...JSON.parse(settings) as object, backup: { schedule: 'daily', retention: 3 } })); platform.clearConfigCache();
    const sets = join(p.layout.root, 'state/backups/recovery'); await rename(sets, sets + '-before').catch(() => undefined);
    const controller = new AbortController(), backups: unknown[] = [];
    await startBackupSchedule(p.root, { env: { ...p.env, ...RUNTIME } }, controller.signal, { onBackup(event) { backups.push(event); controller.abort(); } });
    expect(backups).toMatchObject([{ status: 'created' }]);
  }, 120_000);
  it('a person who takes the store but not the loss of the environment values keeps the environment store, and is asked only the open question next time', async () => {
    const f = await installation({ files: 'pair', ledger: 'new', store: ENV }), command = ['secret', 'store', '--to', STORE, '--scope', 'scope']; await reference(f, ENV);
    const service = await f.start(RUNTIME), first = await cli(f, command, { env: RUNTIME, card: title => MISSING.test(title) ? 'cancel' : 'apply' });
    expect(first.exit).not.toBe(0); expect(first.cards).toEqual([expect.stringMatching(TRUST), expect.stringMatching(MISSING)]);
    expect(await f.review()).toBe('other'); // still on the environment store
    const next = await succeed(f, command, { env: RUNTIME }); expect(next.cards).toEqual([expect.stringMatching(MISSING)]);
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); await f.stop(service);
  });
  it.each(['pair', 'none'] as const)('without a selection and with a value only in the environment, the first key names its way to the store (%s)', async files => {
    const f = await installation({ files, ledger: 'new', store: null }); await reference(f, null);
    const service = await f.start(RUNTIME), set = ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], walked: string[] = [];
    for (let turn = 0; turn < 4; turn++) {
      const done = await cli(f, set, { value: 'reached', env: RUNTIME }); if (!done.exit) break;
      const next = named(done.text); expect(next, done.text).toBeDefined(); walked.push(next!.slice(0, 3).join(' ')); await succeed(f, next!, { env: RUNTIME });
    }
    expect(walked).not.toContain('secret store start-empty'); expect(await (await f.open()).get('GOAL')).toBe('reached');
    expect(await (await f.open()).get('BACKUP_PASSPHRASE') ?? null).toBe(files === 'pair' ? PHRASE : null); await f.stop(service);
  });
});
