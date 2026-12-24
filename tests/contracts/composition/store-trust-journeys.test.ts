import { describe, expect, it, vi } from 'vitest';
import { installation, PHRASE, STORE, storeUpgradeCase } from '../support/store-upgrade.js';
import { ENV, journeys, MISSING, reference, RUNTIME, TRUST } from '../support/store-journeys.js';
import { cli, named, succeed } from '../support/store-person.js';

// The walks themselves are in store-journeys.ts; each file of this name takes its share of the installation forms.
storeUpgradeCase();
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
describe.skipIf(process.platform !== 'linux')('from beta.2.2 to an open store', () => {
  journeys(0);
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
