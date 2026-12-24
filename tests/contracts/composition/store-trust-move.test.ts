import { appendFile, copyFile, cp, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as principal from '#adapters/core/local-principal/index.js';
import * as adapters from '#adapters/index.js';
import * as platform from '#platform/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import * as composition from '#composition/core/root/index.js';
import { storeReviewText } from '#surfaces/core/cli-kit/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { attach, installation, PHRASE, resign, storeUpgradeCase, type Installation, type Project } from '../support/store-upgrade.js';
import { cli, succeed } from '../support/store-person.js';
import { ADOPT, EMPTY, stateOf, trustOf } from '../support/store-interruptions.js';
import { arrive, contentOf, dies, identityFile, JOIN, MOVE, relocated, REPLACED } from '../support/store-move.js';

// A store that moved for good: another computer, or another path of the global folder. The files are really copied; the machine identity is the case's own.
const host = vi.hoisted(() => ({ id: 'c'.repeat(32) as string | null }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-crash.js')).interruptible(await original());
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id') return real.readFile(...args);
    if (host.id === null) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return host.id;
  }) as typeof real.readFile };
});
storeUpgradeCase();
const OLD = 'c'.repeat(32), NEW = 'd'.repeat(32), LIST = ['secret', 'list', '--scope', 'scope'], KEEP = ['init', 'identity', '--keep'], left: string[] = [];
afterEach(async () => { host.id = OLD; for (const path of left.splice(0)) await rm(path, { recursive: true, force: true }); });
/** Everything this account has here is now on another computer. */
const newComputer = async (f: Installation) => { left.push(await arrive(f)); host.id = NEW; };
const adopted = async (ledger: 'old' | 'new' = 'new') => { const f = await installation({ files: 'pair', ledger }); await succeed(f, ADOPT); return f; };
const REGISTRATION = 'installation/registration.json', registered = async () => { vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true); const f = await adopted(); await succeed(f, ['terminal', 'attach', '--register', '--scope', 'scope', '--apply'], { card: () => 'yes' }); return f; };
const works = async (p: Project, name: string) => { await (await p.open(p.scope)).set(name, name + '-value'); expect(await (await p.open(p.scope)).get(name)).toBe(name + '-value'); expect(await (await p.open(p.scope)).get('BACKUP_PASSPHRASE')).toBe(PHRASE); };
const everything = (f: Installation) => contentOf(trustOf(f), f.global, dirname(identityFile(f)));

describe.skipIf(process.platform !== 'linux')('a store that moved to another computer', () => {
  it('one command and one card keep the identity and move the store; the ledger says who, when, and from where to where', async () => {
    const f = await adopted(), { place } = await stateOf(f); await newComputer(f);
    const told = await cli(f, LIST); expect(told.text).toContain('INSTALLATION_IDENTITY_RELOCATED'); expect(told.text).toContain('deckent secret store adopt');
    const done = await succeed(f, ADOPT); expect(done.cards).toEqual([MOVE]);
    expect((await succeed(f, LIST)).cards).toEqual([]); await works(f, 'FIRST'); await f.stop(await f.start());
    const events = await f.events(), last = events.filter(event => ['installation-rebind', 'store-trust'].includes(event.kind)).slice(-3), to = (await stateOf(f)).place;
    expect(last).toMatchObject([{ kind: 'installation-rebind', class: 'moved', phase: 'intent', admission: { basis: 'human-tty' } }, { kind: 'installation-rebind', phase: 'succeeded' },
      { kind: 'store-trust', action: 'move', fromPlace: place, toPlace: to }]); expect(to).not.toBe(place);
    expect((await stateOf(f)).owners.map(entry => entry.path)).toEqual([f.data]);
  }, 60_000);
  // The account's registration belongs to installations with other size limits: no size of it stops the decision of this one.
  it.each(['move', 'join'] as const)('%s: a valid source registration of many projects, larger than 64 KiB, does not stop the decision', async kind => {
    const f = await registered(), path = join(f.global, REGISTRATION), value = JSON.parse(await readFile(path, 'utf8')) as { registrationId: string; source: Record<string, unknown> & { location: object } };
    const { companyId, scopeId, owner: actor, location } = value.source, entries = Array.from({ length: 200 }, (_, index) => ({ state: 'revoked', planDigest: 'a'.repeat(64),
      attachment: { schemaVersion: 1, registrationId: value.registrationId, projectId: randomUUID(), companyId, scopeId, actor, commandId: randomUUID(), location: { ...location, canonicalRoot: `/srv/project-${index}` } } }));
    // Another installation may allow far more than any limit of this one; blank lines keep the record valid.
    await writeFile(path, JSON.stringify({ ...value, entries }) + (kind === 'join' ? '\n'.repeat(17 * 1024 * 1024) : '')); expect((await stat(path)).size).toBeGreaterThan(65_536); platform.clearConfigCache();
    if (kind === 'move') { await newComputer(f); expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); await works(f, 'FIRST'); }
    else { // This installation's own limit is smaller than the record that another one keeps.
      const second = await installation({ files: 'pair', ledger: 'new', beside: f }), config = second.layout.bootstrapConfigPath;
      await writeFile(config, JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')) as object, installation: { profileMaxBytes: 65_536 } })); platform.clearConfigCache();
      expect((await succeed(second, ADOPT)).cards).toEqual([JOIN]); await works(second, 'SECOND'); await works(f, 'FIRST'); }
    expect((JSON.parse(await readFile(path, 'utf8')) as { entries: unknown[] }).entries).toHaveLength(200);
  }, 60_000);
  it('a damaged receipt of any size is replaced by the decision that joins the store again', async () => {
    const f = await adopted(); await writeFile(f.receipt, 'x'.repeat(70_000)); expect((await succeed(f, ADOPT)).cards).toEqual([JOIN]); await works(f, 'FIRST');
  }, 60_000);
  it('after init identity --keep the card is about the store alone, and a later command asks nothing', async () => {
    const f = await adopted(); await newComputer(f); await f.review(false); expect(f.seen.at(-1)).toMatchObject({ move: true, identity: true, join: false });
    const text = storeReviewText(f.seen.at(-1)!, 'en').warning; expect(text).toContain('If the old copy stays on another computer'); expect(storeReviewText(f.seen.at(-1)!, 'tr').warning).toContain('Eski kopya başka bir bilgisayarda kaldıysa'); expect(text).toContain('init identity --keep'); expect(text).toContain('installation.machineIdentity.source');
    await succeed(f, KEEP); const closed = await cli(f, LIST); expect(closed.text).toContain('deckent secret store adopt --scope scope'); expect(closed.text).not.toContain('start-empty');
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ move: true, identity: false }); expect(await f.review()).toBe('current'); await works(f, 'FIRST');
  }, 60_000);
  it('the other installations are named, and each comes back with one card of its own', async () => {
    const f = await adopted(), second = await installation({ files: 'pair', ledger: 'new', beside: f }); await succeed(second, ADOPT); await newComputer(f);
    expect((await cli(second, EMPTY)).cards).toEqual([]);
    expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); await works(f, 'FIRST');
    await second.review(false); expect(second.seen.at(-1)).toMatchObject({ move: false, join: true, identity: true, others: [f.data] });
    expect((await succeed(second, ADOPT)).cards).toEqual([JOIN]); await works(second, 'SECOND'); await works(f, 'AGAIN');
    expect((await stateOf(f)).owners.map(entry => entry.path).sort()).toEqual([f.data, second.data].sort());
  }, 60_000);
  it('with an attached project the project relocates by its own command first, and then one card moves the source and the store', async () => {
    vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const f = await adopted(), p = await attach(f); await newComputer(f); const before = await everything(f);
    const told = await cli(f, ADOPT); expect(told.cards).toEqual([]); expect(told.text).toContain('terminal attach --relocate'); expect(await everything(f)).toEqual(before);
    await succeed(p, ['terminal', 'attach', '--relocate', '--scope', 'attached', '--apply'], { card: () => 'yes' });
    expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); await works(f, 'FIRST'); await works(p, 'ATTACHED');
  }, 60_000);
  it('the first installation of an account, which setup registers as a source, needs one card too', async () => {
    const f = await registered(); await newComputer(f); expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); await works(f, 'FIRST');
    expect((JSON.parse(await readFile(join(f.global, REGISTRATION), 'utf8')) as { source: { location: { inode: string } } }).source.location.inode).toBe(String((await stat(f.data)).ino));
  }, 60_000);
  it('that installation finishes a move that stopped at any point with the same command', async () => {
    let cuts = 0;
    for (let at = 0, done = false; !done; at++) {
      const f = await registered(); await newComputer(f);
      done = await dies([trustOf(f), f.global, dirname(identityFile(f))], at, () => cli(f, ADOPT)); if (!done) { cuts++; expect((await succeed(f, ADOPT)).cards.length, `cut ${at}`).toBeLessThan(2); }
      await works(f, 'FIRST'); expect((await stateOf(f)).owners, `cut ${at}`).toHaveLength(1);
    }
    expect(cuts).toBeGreaterThan(8);
  }, 150_000);
  it('before the ledger upgrade the decision waits in the signed record and reaches the ledger once', async () => {
    const f = await adopted(), db = new DatabaseSync(f.ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close(); await newComputer(f);
    expect((await succeed(f, ADOPT)).cards).toEqual([MOVE]); expect(await f.waiting()).toBe(1);
    await f.stop(await f.start()); expect(await f.waiting()).toBe(0); expect((await f.decisions()).filter(action => action === 'move')).toHaveLength(1); await works(f, 'FIRST');
  }, 60_000);
  it('only a person at a terminal with the permission for the store may do it; nothing is written before both are proven', async () => {
    const f = await adopted(); await newComputer(f); const before = await everything(f), witness = { code: 'AUTHORITY_WITNESS_REQUIRED' };
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false); await expect(f.review()).rejects.toMatchObject(witness); vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await expect(f.review()).rejects.toMatchObject(witness); vi.mocked(platform.automationMarker).mockReturnValue(null);
    await expect(adapters.withMcpPrincipal(() => f.review())).rejects.toMatchObject(witness); expect((await cli(f, [...ADOPT, '--yes'])).exit).not.toBe(0);
    const policy = platform.productResourcePath(f.layout, 'policy'), granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string } }[] };
    await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => row.resource.kind !== 'secret') })); await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_SWITCH_DENIED' });
    await writeFile(policy, granted); expect(f.seen).toEqual([]); expect(await f.review(false)).toBe('cancelled'); expect(await everything(f)).toEqual(before);
  }, 60_000);
  it.each(['changed content', 'an older copy', 'no key file', 'another key file', 'an unfinished write', 'no record', 'an unsigned record', 'no machine identity'] as const)('%s is refused without a card', async what => {
    const f = await adopted(), sealed = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key'), older = await readFile(sealed); await (await f.open()).set('LATER', 'value');
    if (what === 'an unfinished write') await resign(f, state => { state['pending'] = 'initializing'; });
    await newComputer(f);
    if (what === 'changed content') await appendFile(sealed, '\n'); if (what === 'an older copy') await writeFile(sealed, older); if (what === 'no key file') await unlink(key);
    if (what === 'another key file') await writeFile(key, Buffer.alloc(32, 7)); if (what === 'no record') await rm(trustOf(f), { recursive: true });
    if (what === 'an unsigned record') await writeFile(f.journal, (await readFile(f.journal, 'utf8')).replace(/"generation": ?\d+/u, '"generation": 9')); if (what === 'no machine identity') host.id = null;
    // With the identity already kept, the store is judged alone.
    for (const kept of [false, true]) {
      if (kept && what !== 'no machine identity') await succeed(f, KEEP);
      const before = await everything(f), refused = await cli(f, ADOPT); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]); expect(await everything(f)).toEqual(before);
    }
  }, 60_000);
  it('an older copy on the same computer is never offered as a move', async () => {
    const f = await adopted(), sealed = join(f.global, 'secrets.sealed.json'), older = await readFile(sealed); await (await f.open()).set('LATER', 'value'); await writeFile(sealed, older);
    const refused = await cli(f, ADOPT); expect(refused.exit).not.toBe(0); expect(refused.cards).toEqual([]);
  });
});

describe.skipIf(process.platform !== 'linux')('a global folder with another path', () => {
  it.each(['the same computer', 'another computer'] as const)('%s: one card; the former record keeps every byte', async where => {
    const f = await adopted(), second = await installation({ files: 'pair', ledger: 'new', beside: f }); await succeed(second, ADOPT); if (where === 'another computer') await newComputer(f);
    const former = dirname(f.journal), before = await contentOf(former), p = await relocated(f, join(f.base, 'elsewhere')), other = await relocated(second, p.global, false);
    if (where === 'the same computer') expect((await cli(p, LIST)).text).toContain('deckent secret store adopt --scope scope');
    expect((await succeed(p, ADOPT)).cards).toEqual([MOVE]); await works(p, 'FIRST'); expect(await contentOf(former)).toEqual(before);
    expect((await succeed(other, ADOPT)).cards).toEqual([JOIN]); await works(other, 'SECOND'); await works(p, 'AGAIN');
  }, 60_000);
  it('without the receipt nothing names the former record, and nothing is offered', async () => {
    const f = await adopted(); await unlink(f.receipt); const p = await relocated(f, join(f.base, 'elsewhere')), done = await cli(p, ADOPT, { card: () => 'cancel' });
    expect(done.cards).not.toContain(MOVE); expect(done.exit).not.toBe(0);
  });
});

describe.skipIf(process.platform !== 'linux')('the confirmation serves only what the card showed', () => {
  const swap = async (path: string) => { await rename(path, path + '-shown'); await cp(path + '-shown', path, { recursive: true, filter: name => !name.includes('-lock') }); };
  const changes: Record<string, (f: Installation) => Promise<void>> = {
    'the identity record': async f => { const path = identityFile(f), record = JSON.parse(await readFile(path, 'utf8')) as { binding: { inode: string } }; record.binding.inode += '1'; await writeFile(path, JSON.stringify(record)); },
    'the computer': async () => { host.id = 'e'.repeat(32); }, 'the global folder': f => swap(f.global), 'the installation folder': f => swap(f.data),
    'the trust folder': f => swap(trustOf(f)), 'the record folder': f => swap(dirname(f.journal)), 'the signed record': f => resign(f, state => { state['instance'] = '00000000-0000-4000-8000-000000000001'; }),
    'the store file': async f => { const path = join(f.global, 'secrets.sealed.json'); await copyFile(path, path + '.new'); await rename(path + '.new', path); },
    'the policy': async f => { const path = platform.productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(path, 'utf8')) as { grants: { resource: { kind: string } }[] }; await writeFile(path, JSON.stringify({ ...policy, grants: policy.grants.filter(row => row.resource.kind !== 'secret') })); },
  };
  it.each(Object.entries(changes))('%s changes while the card is open: nothing is written', async (_name, change) => {
    const f = await adopted(); await newComputer(f); let before: unknown;
    await expect(reviewStore(f.root, 'scope', { env: f.env }, async review => { expect(review).toMatchObject({ move: true, identity: true }); await change(f); before = await everything(f); return true; })).rejects.toBeInstanceOf(platform.DeckentError);
    expect(before).toBeDefined(); expect(await everything(f)).toEqual(before);
  }, 60_000);
  // The same bytes in another file are not what the card showed: one rule for the moved store and for the store another installation moved first.
  it.each((['move', 'join'] as const).flatMap(kind => Object.keys(REPLACED).map(what => [kind, what] as const)))('%s with the identity: %s put back with the same content while the card is open: nothing is written', async (kind, what) => {
    const f = await adopted(), p = kind === 'move' ? f : await installation({ files: 'pair', ledger: 'new', beside: f }); if (p !== f) await succeed(p, ADOPT);
    await newComputer(f); if (p !== f) await succeed(f, ADOPT); let before: unknown; const all = () => contentOf(trustOf(f), f.global, p.data);
    await expect(reviewStore(p.root, 'scope', { env: p.env }, async review => { expect(review).toMatchObject({ [kind]: true, identity: true }); await REPLACED[what]!(p); before = await all(); return true; })).rejects.toBeInstanceOf(platform.DeckentError);
    expect(before).toBeDefined(); expect(await all()).toEqual(before);
  }, 60_000);
  it.each(['the project identity', 'the receipt'])('%s put back with the same content after the identity was kept: the store is not written', async what => {
    const f = await adopted(); await newComputer(f); let record: string | undefined; const real = adapters.FileInstallationIdentityStore.prototype.resolvePlainRelocation;
    const kept = vi.spyOn(adapters.FileInstallationIdentityStore.prototype, 'resolvePlainRelocation').mockImplementation(async function (this: adapters.FileInstallationIdentityStore, ...args) {
      const result = await real.apply(this, args); await REPLACED[what]!(f); record = await readFile(f.journal, 'utf8'); return result;
    });
    await expect(f.review()).rejects.toBeInstanceOf(platform.DeckentError); expect(record).toBeDefined(); expect(await readFile(f.journal, 'utf8')).toBe(record);
    kept.mockRestore(); expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ move: true, identity: false }); await works(f, 'FIRST');
  }, 60_000);
  it.each(['move', 'join'] as const)('%s: a file put back with the same content at any later look, also under the store lock, stops the write', async kind => {
    const f = await adopted(), p = kind === 'move' ? f : await installation({ files: 'pair', ledger: 'new', beside: f }); if (p !== f) await succeed(p, ADOPT);
    await newComputer(f); if (p !== f) await succeed(f, ADOPT); const real = composition.storeMachine, late = vi.spyOn(composition, 'storeMachine'), record = await readFile(f.journal, 'utf8'); let looks = 0, locked = 0;
    // Each turn lets one more look pass. Once the signed record was replaced, the decision is made; before that nothing is written.
    for (let written = false; !written; looks++) {
      let count = 0; late.mockImplementation((site, authorize, unchanged) => real(site, authorize, unchanged && (async () => {
        if (count++ === looks) { written = await readFile(f.journal, 'utf8') !== record; if (!written) { await REPLACED['the project identity']!(p); if (await stat(join(f.global, 'secrets.sealed.json.write-lock')).catch(() => null)) locked++; } } await unchanged(); })));
      const done = await p.review().then(() => true, () => false); expect(done, `look ${looks}`).toBe(written); expect(await readFile(f.journal, 'utf8') === record, `look ${looks}`).toBe(!written);
    }
    expect(locked).toBeGreaterThan(4); late.mockImplementation(real); await works(p, 'FIRST');
  }, 60_000);
  it('the card a person sees names the former place, as far as the records keep it', async () => {
    const f = await adopted(), { place } = await stateOf(f), bodies: string[] = [], card = (_title: string, body: string) => { bodies.push(body); return 'cancel'; }; await newComputer(f); await cli(f, ADOPT, { card });
    for (const part of [`Former place of this installation: ${f.data}, on another computer`, `Former place of the store: ${f.global} (place ${place.slice(0, 12)}`, 'keeps its identity here']) expect(bodies[0]).toContain(part);
    await f.review(false); const { guide } = storeReviewText(f.seen.at(-1)!, 'tr'); expect(guide.join(' ')).toContain('başka bir bilgisayarda'); expect(guide.join(' ')).toContain(place.slice(0, 12));
    host.id = OLD; const g = await adopted(), p = await relocated(g, join(g.base, 'elsewhere')), former = (await stateOf(g)).place; await cli(p, ADOPT, { card });
    expect(bodies[1]).toContain(`another global folder, whose path its record does not keep (place ${former.slice(0, 12)}`); expect(bodies[1]).not.toContain('Former place of this installation');
  }, 60_000);
  it('the registration of a source changes while the card is open: nothing is written', async () => {
    const f = await registered(), path = join(f.global, REGISTRATION); await newComputer(f); let before: unknown;
    await expect(reviewStore(f.root, 'scope', { env: f.env }, async () => { await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')) as object, registrationId: '00000000-0000-4000-8000-000000000001' })); before = await everything(f); return true; })).rejects.toBeInstanceOf(platform.DeckentError);
    expect(before).toBeDefined(); expect(await everything(f)).toEqual(before);
  }, 60_000);
  it.each(['the global folder', 'the trust folder', 'the signed record'])('%s changes after the identity was kept: the store is not written', async name => {
    const f = await adopted(); await newComputer(f); let record: string | undefined;
    const real = adapters.FileInstallationIdentityStore.prototype.resolvePlainRelocation;
    vi.spyOn(adapters.FileInstallationIdentityStore.prototype, 'resolvePlainRelocation').mockImplementation(async function (this: adapters.FileInstallationIdentityStore, ...args) {
      const result = await real.apply(this, args); await changes[name]!(f); record = await readFile(f.journal, 'utf8'); return result;
    });
    await expect(f.review()).rejects.toBeInstanceOf(platform.DeckentError); expect(record).toBeDefined(); expect(await readFile(f.journal, 'utf8')).toBe(record);
    vi.mocked(adapters.FileInstallationIdentityStore.prototype.resolvePlainRelocation).mockRestore();
    // The identity is kept, so the same command goes on with the store alone.
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ move: true, identity: false }); await works(f, 'FIRST');
  }, 60_000);
});
