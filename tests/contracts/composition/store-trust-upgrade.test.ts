import { chmod, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as composition from '#composition/core/root/index.js';
import * as platform from '#platform/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { inspectConfiguredSecretInventory } from '#composition/core/secrets/index.js';
import { admitConfiguredSecretSet, setConfiguredSecret, switchConfiguredSecretStore } from '#composition/core/runtime-service/index.js';
import { storeReviewText } from '#surfaces/core/cli-kit/index.js';
import { CURRENT_LEDGER_VERSION, openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { legacyEnvelope } from '../support/sealed-codec.js';
import { replaceFolder } from '../support/target-swap.js';
import { installation, onlyThePerson, PHRASE, refusal, resign, SQLITE, STORE, storeUpgradeCase } from '../support/store-upgrade.js';

storeUpgradeCase();

describe.skipIf(process.platform !== 'linux')('encrypted store decisions on an installation coming from beta.2.2', () => {
  it('a required pre-upgrade backup whose passphrase is in the unadopted store: the decision works on the old ledger, then the backup, the upgrade and one audit record follow', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' });
    await expect(f.start()).rejects.toMatchObject(refusal('unadopted'));
    const before = await readFile(f.ledger);
    expect(await f.review(false)).toBe('cancelled');
    await expect(stat(f.journal)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await f.review()).toBe('accepted');
    expect(f.seen.at(-1)).toMatchObject({ upgrade: true, empty: false, resuming: false });
    // Nothing touched the old ledger: the signed machine record keeps the decision.
    expect(await readFile(f.ledger)).toEqual(before); expect(f.version()).toBe(75); expect(await f.waiting()).toBe(1);
    expect(await f.review()).toBe('current');
    const settle = composition.settleStoreAudits;
    // A crash after the ledger record and before the machine record is cleared repeats the same event, never a second one.
    vi.spyOn(composition, 'settleStoreAudits').mockImplementationOnce((config, env, record) => settle(config, env, async events => { await record(events); throw new Error('interrupted'); }));
    await f.stop(await f.start());
    expect(f.version()).toBe(CURRENT_LEDGER_VERSION); expect(await f.waiting()).toBe(1); expect(await f.decisions()).toEqual(['upgrade']);
    const sets = join(f.layout.root, 'state/backups/recovery'), [set] = await readdir(sets);
    const saved = new DatabaseSync(join(sets, set!, 'ledger.db'), { readOnly: true });
    try { expect(saved.prepare('PRAGMA user_version').get()?.['user_version']).toBe(75); } finally { saved.close(); }
    await f.stop(await f.start());
    expect(await f.waiting()).toBe(0); expect(await f.decisions()).toEqual(['upgrade']);
    await f.stop(await f.start());
    expect(await f.decisions()).toEqual(['upgrade']);
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
  });

  it.each([['encrypted', STORE], ['environment', 'core.secret-store.env@1'], ['plain file', 'core.secret-store.file@1'], ['no', null]] as const)('a required pre-upgrade backup without any passphrase (%s store): the named commands save it on the old ledger, then the backup and the upgrade follow', async (_kind, store) => {
    const f = await installation({ files: 'none', ledger: 'old', backup: 'before-upgrade', store }), options = { env: f.env }, moved = store !== STORE;
    if (store === STORE) expect(await f.review()).toBe('accepted');
    const blocked = await f.start().catch(error => error);
    expect(blocked).toMatchObject({ code: 'BACKUP_SCHEDULE_SECRET_REQUIRED' });
    for (const locale of ['en', 'tr'] as const) {
      const text = blocked.localize(locale).message;
      expect(text).toContain('deckent secret set BACKUP_PASSPHRASE --main --scope scope'); expect(text).not.toContain('config.json');
      if (store !== STORE) expect(text).toContain(`deckent secret store --to ${STORE} --scope scope`);
    }
    const before = await readFile(f.ledger), set = (value = PHRASE) => { platform.clearConfigCache(); return setConfiguredSecret(f.root, { schemaVersion: 1, scopeId: 'scope', name: 'BACKUP_PASSPHRASE', value }, options); };
    const admit = (name = 'BACKUP_PASSPHRASE') => { platform.clearConfigCache(); return admitConfiguredSecretSet(f.root, 'scope', name, options); };
    if (moved) {
      await expect(admit()).rejects.toMatchObject({ code: 'BACKUP_SCHEDULE_SECRET_REQUIRED', params: { target: STORE } });
      await expect(set()).rejects.toMatchObject({ code: 'BACKUP_SCHEDULE_SECRET_REQUIRED', params: { target: STORE } });
      expect(await f.review(true, 'switch')).toBe('accepted'); platform.clearConfigCache();
      const move = () => { platform.clearConfigCache(); return switchConfiguredSecretStore(f.root, { schemaVersion: 1, scopeId: 'scope', to: STORE, confirmDowngrade: false, confirmEnvMissing: true }, options); };
      await onlyThePerson(f, move, 'SECRET_STORE_SWITCH_DENIED', 'switch');
      expect(await move()).toMatchObject({ status: 'switched' });
    }
    // No service is asked for before the value prompt; every other key still needs one.
    await admit(); await expect(admit('OTHER_KEY')).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    await onlyThePerson(f, set, 'SECRET_CHANGE_DENIED', 'set'); expect(await (await f.open()).listNames()).toEqual([]);
    expect(await set()).toMatchObject({ action: 'set', backend: STORE }); expect(await set()).toMatchObject({ action: 'set' });
    expect(await readFile(f.ledger)).toEqual(before); expect(f.version()).toBe(75);
    expect(await readFile(f.journal, 'utf8')).not.toContain(PHRASE);
    await f.stop(await f.start());
    expect(f.version()).toBe(CURRENT_LEDGER_VERSION); expect(await readdir(join(f.layout.root, 'state/backups/recovery'))).toHaveLength(1); expect(await f.waiting()).toBe(0);
    // The refusal and both accepted changes are ledger records now; the store decision and the move are too.
    expect((await f.events()).filter(event => event.kind === 'secret-change').map(event => event['decision'])).toMatchObject([{ effect: 'deny' }, { effect: 'allow' }, { effect: 'allow' }]);
    expect((await f.events()).filter(event => event.kind === 'secret-store-switch').map(event => event['decision'])).toMatchObject(moved ? [{ effect: 'deny' }, { effect: 'allow' }] : []);
    expect(await f.decisions()).toHaveLength(1);
  });

  it('preparing the passphrase of a held upgrade never starts the service: the backup would be made with the earlier one', async () => {
    const f = await installation({ files: 'pair', ledger: 'old', backup: 'before-upgrade' }), entry = join(f.base, 'entry.mjs'), started = join(f.base, 'started');
    await writeFile(entry, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(started)}, '');`);
    expect(await f.review()).toBe('accepted'); platform.clearConfigCache();
    const { createCliHost } = await import('#composition/core/cli/internal/host.js'), host = createCliHost({ root: f.root, locale: 'en', signal: new AbortController().signal } as never, entry), before = await readFile(f.ledger);
    // Ready: the preparation came as far as the passphrase prompt, not to an earlier refusal.
    expect(await host.prepareMainSecret!(f.root, 'scope', { env: f.env })).toEqual({ state: 'ready', backend: STORE });
    await expect(stat(started)).rejects.toMatchObject({ code: 'ENOENT' }); expect(await readFile(f.ledger)).toEqual(before);
  });

  it('only the passphrase a held upgrade waits for is saved without a service', async () => {
    const f = await installation({ files: 'none', ledger: 'old', backup: 'before-upgrade' }), options = { env: f.env };
    await f.review();
    await expect(setConfiguredSecret(f.root, { schemaVersion: 1, scopeId: 'scope', name: 'OTHER_KEY', value: 'x' }, options)).rejects.toThrow();
    expect(await (await f.open()).listNames()).toEqual([]);
  });

  it.each(['old', 'new', 'missing'] as const)('a store that was selected but never written starts empty by one decision (%s ledger)', async ledger => {
    const f = await installation({ files: 'none', ledger });
    await expect(f.open().then(store => store.set('NEW', 'value'))).rejects.toMatchObject(refusal('unwritten'));
    expect(await f.review(false)).toBe('cancelled');
    expect((await readdir(f.global)).sort()).toEqual(['config.json']);
    expect(await f.review()).toBe('accepted');
    expect(f.seen).toHaveLength(2); expect(f.seen[1]).toMatchObject({ upgrade: false, empty: true, resuming: false });
    expect(await f.review()).toBe('current'); expect(f.seen).toHaveLength(2);
    if (ledger === 'missing') {
      // No ledger yet: the record waits in the signed machine record until the installation has one.
      await f.stop(await f.start()); expect(await f.waiting()).toBe(1);
      openSqliteLedger(f.ledger, SQLITE).close(); await chmod(f.ledger, 0o600);
    }
    await f.stop(await f.start());
    expect(await f.decisions()).toEqual(['empty-start']); expect(await f.waiting()).toBe(0);
    const store = await f.open();
    expect(await store.listNames()).toEqual([]); await store.set('NEW', 'value'); expect(await store.get('NEW')).toBe('value');
    // The decision is consumed: a file that disappears later is a loss, not a new empty start.
    for (const name of ['secrets.sealed.json', 'secrets.key']) await unlink(join(f.global, name));
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await unlink(f.receipt);
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await expect(f.open().then(value => value.set('NEW', 'again'))).rejects.not.toMatchObject(refusal('unwritten'));
    expect(f.seen).toHaveLength(2);
  });

  it.each((['envelope', 'key', 'binding'] as const).flatMap(files => (['old', 'new'] as const).map(ledger => [files, ledger] as const)))('a half store (only the %s, %s ledger) is never offered an empty start; only the explicit command leaves it behind', async (files, ledger) => {
    const f = await installation({ files, ledger });
    await expect(f.review()).rejects.toMatchObject(refusal('invalid-pair'));
    expect(f.seen).toEqual([]); await expect(stat(f.journal)).rejects.toMatchObject({ code: 'ENOENT' });
    await f.stop(await f.start());
    expect(await f.review(true, 'start-empty')).toBe('accepted'); expect(f.seen).toMatchObject([{ setAside: true }]);
  });

  it('an interrupted empty start is finished only as the same decision; a file that arrives in between keeps it closed', async () => {
    const f = await installation({ files: 'none', ledger: 'old' });
    vi.spyOn(composition, 'consumeStoreUse').mockRejectedValueOnce(new Error('interrupted'));
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await expect(f.open().then(store => store.listNames())).rejects.toMatchObject(refusal('interrupted'));
    await legacyEnvelope(f.global).set('OTHER', 'arrived');
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    for (const name of ['secrets.sealed.json', 'secrets.key']) await unlink(join(f.global, name));
    expect(await f.review()).toBe('accepted');
    // Both confirmations are on record, each under its own event.
    expect(f.seen.at(-1)).toMatchObject({ empty: true, resuming: true }); expect(await f.waiting()).toBe(2);
    await f.stop(await f.start()); expect(await f.decisions()).toEqual(['empty-start', 'empty-start']);
  });

  it('a stop after the receipt leaves the ordinary first-write decision, on the old ledger too', async () => {
    const f = await installation({ files: 'none', ledger: 'old' }), consume = composition.consumeStoreUse;
    vi.spyOn(composition, 'consumeStoreUse').mockImplementationOnce(async (...args) => { await consume(...args); throw new Error('interrupted'); });
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(await f.review()).toBe('accepted');
    expect(f.seen.at(-1)).toMatchObject({ upgrade: false, empty: false });
    await f.stop(await f.start()); expect(await f.decisions()).toEqual(['empty-start', 'first-write']);
    await (await f.open()).set('NEW', 'value');
  });

  it.each([['pair', 'unadopted'], ['none', 'unwritten']] as const)('an installation on another store is told the switch that decides the encrypted one (%s), and its inventory stays readable', async (files, reason) => {
    const f = await installation({ files, ledger: 'new', store: 'core.secret-store.env@1' });
    expect(await f.review()).toBe('other'); expect(await f.review(true, 'default')).toBe('other');
    const refused = await adapters.openRegisteredSecretStore(STORE, platform.secretHostEnvironment(f.env, f.root, 'scope'), 'linux').listNames().catch(error => error);
    expect(refused).toMatchObject(refusal(reason));
    expect(refused.message).toContain(`deckent secret store --to ${STORE} --scope scope`);
    const leftover = await inspectConfiguredSecretInventory(f.root, 'scope', false, { env: f.env }).catch(error => error);
    expect(leftover).not.toBeInstanceOf(Error);
  });

  it('a second real installation joins the store by one card that names the others; keys, key file and the first installation stay as they were', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' });
    expect(await f.review()).toBe('accepted');
    const second = await installation({ beside: f, files: 'pair', ledger: 'new' }), record = await readFile(f.journal), before = (await readdir(f.global)).sort();
    const envelope = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key'), bytes = [await readFile(envelope), await readFile(key)];
    const closed = await second.open().then(store => store.listNames()).catch(error => error);
    expect(closed).toMatchObject(refusal('other-owner'));
    for (const locale of ['en', 'tr'] as const) { for (const command of ['deckent secret store adopt --scope scope', '--project --scope scope']) expect(closed.localize(locale).message).toContain(command); expect(closed.localize(locale).message).not.toContain('start-empty'); }
    expect(await second.review(false)).toBe('cancelled');
    for (const receipt of [null, 'damaged', JSON.stringify({ schemaVersion: 1, root: platform.sha256(f.global) })]) {
      if (receipt !== null) await writeFile(second.receipt, receipt, { mode: 0o600 });
      await expect(second.review(true, 'start-empty')).rejects.toMatchObject(refusal('other-owner'));
      await expect(second.open().then(store => store.listNames())).rejects.toMatchObject(refusal('other-owner'));
    }
    expect(await readFile(f.journal)).toEqual(record); expect((await readdir(f.global)).sort()).toEqual(before);
    expect(await second.review()).toBe('accepted');
    expect(second.seen.at(-1)).toMatchObject({ join: true, others: [f.data], upgrade: false, empty: false, setAside: false, path: f.global });
    for (const [locale, words] of [['en', ['Join this encrypted store?', 'read, change and delete every key']], ['tr', ['Bu şifreli depoya katılmak istiyor musunuz?', 'bütün anahtarları okur, değiştirir ve siler']]] as const) {
      const card = storeReviewText(second.seen.at(-1)!, locale), text = [card.title, card.target, ...card.guide, card.warning].join('\n');
      for (const word of [...words, f.data, f.global]) expect(text).toContain(word);
    }
    expect([await readFile(envelope), await readFile(key)]).toEqual(bytes); expect((await readdir(f.global)).sort()).toEqual(before);
    expect(await second.decisions()).toEqual(['join']); expect(await f.decisions()).toEqual(['upgrade']);
    await (await second.open()).set('FROM_SECOND', '2'); await (await f.open()).set('FROM_FIRST', '1');
    for (const one of [f, second]) {
      expect(await (await one.open()).listNames()).toEqual(['BACKUP_PASSPHRASE', 'FROM_FIRST', 'FROM_SECOND']); expect(await one.review()).toBe('current');
      expect(await one.review(true, 'start-empty')).toBe('current');
    }
  });

  it('two installations that write at the same time lose no key and count every write once', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' });
    await f.review(); await second.review();
    const generation = async () => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: { current: { generation: number } } }).state.current.generation;
    const stores = [await f.open(), await second.open()], start = await generation(), names = Array.from({ length: 12 }, (_, index) => `KEY_${String(index).padStart(2, '0')}`);
    // Four at a time, two from each installation: a longer queue would measure the two seconds a writer waits for the lock.
    for (let at = 0; at < names.length; at += 4) await Promise.all(names.slice(at, at + 4).map((name, index) => stores[index % 2]!.set(name, name)));
    expect(await generation()).toBe(start + names.length);
    for (const store of stores) { expect(await store.listNames()).toEqual(['BACKUP_PASSPHRASE', ...names]); for (const name of names) expect(await store.get(name)).toBe(name); }
  });

  it('a required pre-upgrade backup of a second installation: joining works on its old ledger and each audit record reaches only its own ledger', async () => {
    const f = await installation({ files: 'pair', ledger: 'old' }); expect(await f.review()).toBe('accepted');
    const second = await installation({ beside: f, files: 'pair', ledger: 'old', backup: 'before-upgrade' });
    await expect(second.start()).rejects.toMatchObject(refusal('other-owner'));
    const ledger = await readFile(second.ledger), trust = await readFile(f.journal), witness = { code: 'AUTHORITY_WITNESS_REQUIRED' };
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false); await expect(second.review()).rejects.toMatchObject(witness);
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await expect(second.review()).rejects.toMatchObject(witness);
    vi.mocked(platform.automationMarker).mockReturnValue(null);
    await expect(adapters.withMcpPrincipal(() => second.review())).rejects.toMatchObject(witness);
    const policy = platform.productResourcePath(second.layout, 'policy'), granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { id: string }[] };
    await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => row.id !== 'first-run-secret-switch') }));
    await expect(second.review()).rejects.toMatchObject({ code: 'SECRET_STORE_SWITCH_DENIED' }); await writeFile(policy, granted);
    expect(second.seen).toEqual([]); expect(await readFile(f.journal)).toEqual(trust);
    expect(await second.review()).toBe('accepted'); expect(await readFile(second.ledger)).toEqual(ledger); expect(await f.waiting()).toBe(2);
    await second.stop(await second.start()); expect(second.version()).toBe(CURRENT_LEDGER_VERSION);
    expect(await second.decisions()).toEqual(['join']); expect(await f.waiting()).toBe(1);
    await f.stop(await f.start()); expect(await f.decisions()).toEqual(['upgrade']); expect(await f.waiting()).toBe(0);
  });

  it.each(['old copy', 'changed file', 'missing key', 'replaced key', 'changed record', 'missing record', 'invalid first write'] as const)('a store its signed record does not prove current (%s) cannot be joined; it may only be left behind, and then the others join the new one', async broken => {
    const f = await installation({ files: 'pair', ledger: 'new' }), envelope = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key');
    const early = await readFile(envelope); await f.review(); await (await f.open()).set('LATER', 'value');
    const second = await installation({ beside: f, files: 'pair', ledger: 'new' }), material = await readFile(key);
    if (broken === 'old copy') await writeFile(envelope, early);
    if (broken === 'changed file') await writeFile(envelope, (await readFile(envelope, 'utf8')) + ' ');
    if (broken === 'missing key') await unlink(key);
    // The same key bytes in another file: a restored copy, not the file the record proves.
    if (broken === 'replaced key') { await rename(key, key + '.old'); await writeFile(key, material, { mode: 0o600 }); }
    if (broken === 'changed record') await writeFile(f.journal, (await readFile(f.journal, 'utf8')).replace('"generation": 2', '"generation": 3'));
    if (broken === 'missing record') await unlink(f.journal);
    // A first write is only ever open on a store that never held a key; beside complete keys the state proves nothing.
    if (broken === 'invalid first write') await resign(f, state => { state['pending'] = 'initializing'; });
    const before = (await readdir(f.global)).sort();
    await expect(second.review()).rejects.toMatchObject(refusal('binding-changed'));
    await expect(second.open().then(store => store.listNames())).rejects.toMatchObject(refusal('binding-changed'));
    expect(second.seen).toEqual([]); expect((await readdir(f.global)).sort()).toEqual(before); await expect(stat(second.receipt)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await second.review(true, 'start-empty')).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ setAside: true, join: false });
    await (await second.open()).set('NEW', 'value');
    await expect((await f.open()).listNames()).rejects.toMatchObject(refusal('other-owner'));
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ join: true, others: [second.data] });
    expect(await (await f.open()).listNames()).toEqual(['NEW']);
  });

  it('an interrupted join never closes the store of the first installation, and the same command finishes it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' });
    await f.review(); vi.spyOn(composition, 'claimStoreUse').mockRejectedValueOnce(new Error('interrupted'));
    await expect(second.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await (await f.open()).set('BETWEEN', 'value'); expect(await f.review()).toBe('current');
    await expect(second.open().then(store => store.listNames())).rejects.toMatchObject(refusal('other-owner'));
    expect(await second.review()).toBe('accepted'); expect(await (await second.open()).get('BETWEEN')).toBe('value');
  });

  it.each(['consumeStoreUse', 'claimStoreUse'] as const)('the receipt goes only into the identity folder that was looked at (%s)', async step => {
    const f = await installation({ files: 'pair', ledger: 'new' }), g = step === 'claimStoreUse' ? await installation({ beside: f, files: 'pair', ledger: 'new' }) : f; if (g !== f) await f.review();
    const write: (site: Parameters<typeof composition.claimStoreUse>[0]) => Promise<void> = composition[step], folder = dirname(g.receipt); let before: string[] = [];
    vi.spyOn(composition, step).mockImplementationOnce(async (site: Parameters<typeof write>[0]) => {
      replaceFolder(folder); if (g !== f) await writeFile(g.receipt, 'the receipt of another store', { mode: 0o600 });
      before = (await readdir(folder)).sort(); await write(site);
    });
    await expect(g.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(before).not.toEqual([]); expect((await readdir(folder)).sort()).toEqual(before);
  });

  it('a first installation interrupted between its record and its receipt still finishes after another one joined and wrote', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' });
    vi.spyOn(composition, 'consumeStoreUse').mockRejectedValueOnce(new Error('interrupted'));
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(await second.review()).toBe('accepted'); await (await second.open()).set('SECOND', 'value');
    expect(await f.review()).toBe('accepted'); expect(await (await f.open()).listNames()).toEqual(['BACKUP_PASSPHRASE', 'SECOND']);
  });

  it('a store that has no key yet is joined and starts by the same card', async () => {
    const f = await installation({ files: 'none', ledger: 'new' }), second = await installation({ beside: f, files: 'none', ledger: 'new' });
    await f.review(); for (const name of ['secrets.sealed.json', 'secrets.key']) await unlink(join(f.global, name));
    await resign(f, state => { state['current'] = { generation: 0, envelope: null, key: null, keyIdentity: null, binding: null }; });
    expect(await second.review()).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ join: true, empty: true });
    expect(storeReviewText(second.seen.at(-1)!, 'en').warning).toContain('The store has no keys yet.');
    await (await second.open()).set('ONE', '1'); expect(await (await f.open()).get('ONE')).toBe('1');
  });

  it.each(['receipt', 'damaged receipt'] as const)('an installation whose own proof is gone while the store is still proven current (%s) confirms it again and keeps every key', async lost => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await f.review(); await (await f.open()).set('KEPT', 'value');
    if (lost === 'receipt') await unlink(f.receipt);
    if (lost === 'damaged receipt') await writeFile(f.receipt, JSON.stringify({ schemaVersion: 1, root: platform.sha256('/other') }));
    await expect(f.open().then(store => store.listNames())).rejects.toMatchObject(refusal('other-owner'));
    await expect(f.review(true, 'start-empty')).rejects.toMatchObject(refusal('other-owner'));
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ join: true, others: [] });
    expect(await (await f.open()).listNames()).toEqual(['BACKUP_PASSPHRASE', 'KEPT']);
    expect((JSON.parse(await readFile(f.journal, 'utf8')) as { state: { owners: unknown[] } }).state.owners).toHaveLength(1);
  });

  it('the bounded list gives a place only to the first installation whose folder is gone; a former identity of the same folder is replaced', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }); await f.review();
    const owners = async () => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: { owners: { path: string }[] } }).state.owners.map(row => row.path);
    const row = (path: string, index: number) => ({ installation: platform.sha256('i' + index), context: platform.sha256('c' + index), path });
    const many = Array.from({ length: 15 }, (_, index) => join(f.base, 'other-' + index)); for (const path of many) await mkdir(path);
    await resign(f, state => { (state['owners'] as unknown[]).push(...many.map(row)); });
    const full = await second.review().catch(error => error); expect(full).toMatchObject(refusal('owners-full'));
    for (const locale of ['en', 'tr'] as const) expect(full.localize(locale).message).toContain('deckent secret store adopt --scope scope');
    for (const index of [4, 7]) await rm(many[index]!, { recursive: true });
    expect(await second.review()).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ replaces: many[4] });
    for (const locale of ['en', 'tr'] as const) expect(storeReviewText(second.seen.at(-1)!, locale).warning).toContain(many[4]); expect(await owners()).toEqual([f.data, ...many.filter((_, index) => index !== 4), second.data]);
    await resign(f, state => { const list = state['owners'] as { installation: string }[]; Object.assign(list.at(-1)!, { installation: 'd'.repeat(64) }); });
    expect(await second.review()).toBe('accepted'); expect(await owners()).toEqual([f.data, ...many.filter((_, index) => index !== 4), second.data]);
  });

  it('the installation the card says it replaces is the one that is replaced: another choice needs another card', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }); await f.review();
    const many = Array.from({ length: 15 }, (_, index) => join(f.base, 'other-' + index)); for (const path of many.filter((_, index) => index !== 4)) await mkdir(path);
    await resign(f, state => { (state['owners'] as unknown[]).push(...many.map((path, index) => ({ installation: platform.sha256('i' + index), context: platform.sha256('c' + index), path }))); });
    const before = await readFile(f.journal), shown: (string | null)[] = []; platform.clearConfigCache();
    await expect(reviewStore(second.root, 'scope', { env: second.env }, async card => { shown.push(card.replaces); await rm(many[1]!, { recursive: true }); return true; })).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(shown).toEqual([many[4]]); expect(await readFile(f.journal)).toEqual(before);
    expect(await second.review()).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ replaces: many[1] });
  });
  it('a store that changes while the card is open is not joined', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }); await f.review();
    platform.clearConfigCache();
    await expect(reviewStore(second.root, 'scope', { env: second.env }, async () => { await (await f.open()).set('MEANWHILE', 'value'); return true; })).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect((JSON.parse(await readFile(f.journal, 'utf8')) as { state: { owners: unknown[] } }).state.owners).toHaveLength(1);
    expect(await (await f.open()).get('MEANWHILE')).toBe('value'); expect(await second.decisions()).toEqual([]); expect(await second.review()).toBe('accepted');
  });

  it('waiting audit records survive when their installation loses its place, and a full record with the longest paths still saves', async () => {
    const f = await installation({ files: 'pair', ledger: 'old' }), second = await installation({ beside: f, files: 'pair', ledger: 'old' }); await f.review();
    type Row = { project: string; event: { eventId: string } };
    const audits = async () => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: { audits: Row[] } }).state.audits, [kept] = await audits();
    // A former identity of the second installation's folder took a decision that never reached a ledger.
    await resign(f, state => {
      (state['owners'] as unknown[]).push({ installation: '3'.repeat(64), context: '2'.repeat(64), path: second.data });
      (state['audits'] as Row[]).push({ project: '1'.repeat(64), event: { ...kept!.event, eventId: randomUUID() } });
    });
    expect(await second.review()).toBe('accepted'); expect((await audits()).map(row => row.project)).toContain('1'.repeat(64)); expect(await audits()).toHaveLength(3);
    await resign(f, state => {
      const owners = state['owners'] as { context: string; installation: string; path: string }[], rows = state['audits'] as Row[];
      while (owners.length < 16) owners.push({ installation: platform.sha256('i' + owners.length), context: platform.sha256('c' + owners.length), path: '/' + String(owners.length).padEnd(4_095, 'p') });
      while (rows.length < 256) rows.push({ project: platform.sha256('p' + rows.length % 16), event: { ...kept!.event, eventId: randomUUID() } });
    });
    await (await f.open()).set('STILL', 'saved'); expect(await (await second.open()).get('STILL')).toBe('saved'); expect(await audits()).toHaveLength(256);
  });

  it('only a person with the switch permission can adopt on the old ledger or leave a store behind; a refusal changes nothing', async () => {
    const f = await installation({ files: 'pair', ledger: 'old' }), policy = platform.productResourcePath(f.layout, 'policy');
    const refused = async (code: string, intent?: 'start-empty') => {
      const before = (await readdir(f.global)).sort(), trust = await readFile(f.journal).catch(() => null), ledger = await readFile(f.ledger);
      const seen = f.seen.length;
      vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false);
      await expect(f.review(true, intent)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
      vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE');
      await expect(f.review(true, intent)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      vi.mocked(platform.automationMarker).mockReturnValue(null);
      await expect(adapters.withMcpPrincipal(() => f.review(true, intent))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      const granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { id: string }[] };
      await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => row.id !== 'first-run-secret-switch') }));
      await expect(f.review(true, intent)).rejects.toMatchObject({ code });
      await writeFile(policy, granted);
      expect(f.seen).toHaveLength(seen); expect((await readdir(f.global)).sort()).toEqual(before);
      expect(await readFile(f.journal).catch(() => null)).toEqual(trust); expect(await readFile(f.ledger)).toEqual(ledger);
    };
    await refused('SECRET_STORE_SWITCH_DENIED');
    expect(await f.review()).toBe('accepted'); await unlink(f.journal);
    await refused('SECRET_STORE_SWITCH_DENIED', 'start-empty');
    expect(await f.review(true, 'start-empty')).toBe('accepted');
  });

  it.each(['record', 'folder', 'moved', 'key', 'rolled back', 'first write'] as const)('a store its proof no longer opens (%s) is left behind unopened and an empty one starts by one decision', async lost => {
    const f = await installation({ files: 'pair', ledger: 'old' }), envelope = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key'), locked = platform.withBoundTextTarget;
    const early = await readFile(envelope).catch(() => null);
    expect(await f.review()).toBe('accepted'); await f.stop(await f.start());
    await (await f.open()).set('OLD_KEY', 'CANARY-old-value');
    if (lost === 'record') await unlink(f.journal);
    if (lost === 'folder' || lost === 'moved') await rm(join(f.machine, '.deckent-trust'), { recursive: true });
    // Another global folder has neither a record of its own nor this receipt.
    if (lost === 'moved') await writeFile(f.receipt, JSON.stringify({ schemaVersion: 1, root: platform.sha256('/other') }));
    if (lost === 'key') await unlink(key);
    if (lost === 'first write') {
      // A stop inside the very first write: the signed record says a file is being created and none is trusted.
      for (const name of [envelope, key, f.receipt]) await unlink(name);
      await rm(join(f.machine, '.deckent-trust'), { recursive: true });
      vi.spyOn(platform, 'withBoundTextTarget').mockImplementation((path, work, ...rest) => locked(path, held => work(path === envelope ? { ...held, publish: async () => { throw new Error('interrupted'); } } : held), ...rest));
      await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' }); vi.mocked(platform.withBoundTextTarget).mockRestore();
      expect(JSON.parse(await readFile(f.journal, 'utf8'))).toMatchObject({ state: { pending: 'initializing' } });
    }
    if (lost === 'rolled back') await writeFile(envelope, early!);
    const old = await readFile(envelope).catch(() => null);
    const closed = await (await f.open()).listNames().then(() => null, error => error);
    expect(closed).toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    for (const locale of ['en', 'tr'] as const) expect(closed.localize(locale).message).toContain('deckent secret store start-empty --scope scope');
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(await f.review(false, 'start-empty')).toBe('cancelled'); expect(await readFile(envelope).catch(() => null)).toEqual(old);
    expect(await f.review(true, 'start-empty')).toBe('accepted');
    expect(f.seen.at(-1)).toMatchObject({ setAside: true, upgrade: false, empty: false });
    const store = await f.open(); expect(await store.listNames()).toEqual([]);
    const names = await readdir(f.global), aside = names.filter(name => name.includes('.set-aside.'));
    if (old) expect(await readFile(join(f.global, aside.find(name => name.startsWith('secrets.sealed.json'))!))).toEqual(old);
    await store.set('NEW_KEY', 'value');
    // The old content never returns, not even in its original place with its original key.
    const current = await readFile(envelope);
    await writeFile(envelope, old ?? early!); await expect(store.listNames()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await writeFile(envelope, current); expect(await store.listNames()).toEqual(['NEW_KEY']);
    expect(await f.review(true, 'start-empty')).toBe('current');
    expect((await f.decisions()).at(-1)).toBe('set-aside');
  });

  it('start-empty never leaves an adoptable or open store behind', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' });
    await expect(f.review(true, 'start-empty')).rejects.toMatchObject(refusal('unadopted'));
    expect(await f.review()).toBe('accepted'); expect(await f.review(true, 'start-empty')).toBe('current');
    expect(f.seen).toHaveLength(1); expect((await readdir(f.global)).some(name => name.includes('.set-aside.'))).toBe(false);
  });
});
