import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as composition from '#composition/core/root/index.js';
import * as platform from '#platform/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { inspectConfiguredSecretInventory } from '#composition/core/secrets/index.js';
import { admitConfiguredSecretSet, setConfiguredSecret, switchConfiguredSecretStore } from '#composition/core/runtime-service/index.js';
import { startConfiguredRuntimeService } from '../../../src/index.js';
import { firstRunPolicyTemplate } from '#domain/index.js';
import { storeReviewText } from '#surfaces/core/cli-kit/index.js';
import { CURRENT_LEDGER_VERSION, openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { legacyEnvelope } from '../support/sealed-codec.js';

// The installation states a beta.2.2 customer can bring to this version: each one is opened by one person decision, or names why it stays closed.
const STORE = 'core.secret-store.encrypted-file@1', PHRASE = 'CANARY-backup-passphrase', SQLITE = { busyTimeoutMs: 1_000, journalMode: 'wal' as const, durability: 'full' as const };
const roots: string[] = [], services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
beforeEach(() => {
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  vi.spyOn(platform, 'automationMarker').mockReturnValue(null);
});
afterEach(async () => {
  for (const service of services.splice(0)) { await service.stop(); await service.done; }
  vi.restoreAllMocks(); platform.clearConfigCache();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
type Files = 'pair' | 'none' | 'envelope' | 'key' | 'binding';
async function installation(input: Readonly<{ beside?: { base: string; machine: string; global: string }; as?: string; files: Files; ledger: 'old' | 'new' | 'missing'; backup?: 'off' | 'daily' | 'before-upgrade'; store?: string | null }>) {
  const base = input.beside?.base ?? await mkdtemp(join(tmpdir(), 'deckent-store-upgrade-')); if (!input.beside) roots.push(base);
  const own = input.beside ? (input.as ?? 'second') + '-' : '';
  const root = join(base, own + 'project'), data = join(base, own + 'data'), machine = join(base, 'machine');
  const env = { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global'), NO_COLOR: '1' };
  const layout = platform.resolveProductLayout({ projectRoot: root, root: data });
  for (const dir of [root, join(root, '.deckent'), data, join(data, 'state'), env.HOME, env.DECKENT_GLOBAL_HOME, machine]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = (path: string, value: unknown) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
  await file(join(root, '.deckent/config.json'), { layout: { root: data }, backup: { schedule: input.backup ?? 'off', retention: 3 },
    cancellation: { maxConcurrentDeliveries: 1 }, cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { identity: { scopeId: 'scope', serviceId: 'backup-host' } }, toolchains: { update: { atStartup: false, intervalMs: 0 } } });
  await new adapters.FileInstallationIdentityStore(layout, 2000).loadOrCreate();
  await adapters.openLocalIntegrityAuthority(layout, 'authority.key', true);
  const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: adapters.readLocalOsIdentity(), readToolNames: ['read_file'], scratchToolNames: ['write_scratch'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['edit_file', 'run_shell'], writeOperationId: 'workspace.file.write', shellOperationId: 'shell.execute',
    proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  await file(platform.productResourcePath(layout, 'policy'), template.policy); await file(platform.productResourcePath(layout, 'bindings'), template.bindings);
  const ledger = platform.productResourcePath(layout, 'ledger');
  openSqliteLedger(ledger, SQLITE).close(); await chmod(ledger, 0o600);
  // The project identity and the scope's company pin exist before the upgrade, as in a used installation.
  const actual = adapters.machineStoreTrust;
  if (!input.beside) vi.spyOn(adapters, 'machineStoreTrust').mockImplementation(value => actual(value, { home: machine, async unsafeStoreDirectory() { return null; },
    async observe(site) { return { device: '1', machine: 'a'.repeat(64), disk: platform.sha256(site.layout.root), store: 'c'.repeat(64) }; } }));
  const start = async (extra: Record<string, string> = {}) => {
    platform.clearConfigCache();
    const service = await startConfiguredRuntimeService(root, { async onPage() {}, async onError() {} }, { env: { ...env, ...extra } });
    services.push(service); return service;
  };
  const stop = async (service: Awaited<ReturnType<typeof start>>) => { await service.stop(); await service.done; services.splice(services.indexOf(service), 1); };
  // beta.2.2 used this installation before the upgrade; its backup needed no store decision.
  const configPath = join(root, '.deckent/config.json'), configured = await readFile(configPath);
  await file(configPath, { ...JSON.parse(configured.toString()), backup: { schedule: 'off' } });
  await stop(await start());
  await writeFile(configPath, configured);
  if (input.ledger === 'missing') for (const name of ['', '-wal', '-shm']) await rm(ledger + name, { force: true });
  else if (input.ledger === 'old') { const db = new DatabaseSync(ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close(); }
  const global = env.DECKENT_GLOBAL_HOME, legacy = legacyEnvelope(global);
  if (!input.beside && input.files !== 'none') {
    await legacy.set('BACKUP_PASSPHRASE', PHRASE);
    if (input.files === 'envelope') await unlink(join(global, 'secrets.key'));
    if (input.files === 'key' || input.files === 'binding') await unlink(join(global, 'secrets.sealed.json'));
    if (input.files === 'binding') await rename(join(global, 'secrets.key'), join(global, 'personal-store-binding.v1.json'));
  }
  const store = input.store === undefined ? STORE : input.store;
  if (!input.beside) await file(join(global, 'config.json'), store === null ? {} : { secrets: { store } });
  platform.clearConfigCache();
  const seen: Parameters<Parameters<typeof reviewStore>[3]>[0][] = [];
  const review = (answer = true, intent?: Parameters<typeof reviewStore>[4]) => { platform.clearConfigCache(); return reviewStore(root, 'scope', { env }, async value => { seen.push(value); return answer; }, intent); };
  const version = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('PRAGMA user_version').get()!['user_version']; } finally { db.close(); } };
  const decisions = async () => {
    const audit = await adapters.openSqliteAuditStore(ledger, SQLITE, 'forbid');
    try { return audit.page('scope', 0, 1_000).map(row => row.event).filter(event => event.subject.kind === 'store-trust').map(event => (event.subject as { action: string }).action); } finally { audit.close(); }
  };
  const events = async () => {
    const audit = await adapters.openSqliteAuditStore(ledger, SQLITE, 'forbid');
    try { return audit.page('scope', 0, 1_000).map(row => row.event.subject as unknown as { kind: string; [key: string]: unknown }); } finally { audit.close(); }
  };
  const journal = join(machine, '.deckent-trust', platform.sha256(global), 'personal-store-trust.v1.json');
  const waiting = async () => (JSON.parse(await readFile(journal, 'utf8')) as { state: { audits?: unknown[] | null } }).state.audits?.length ?? 0;
  const open = async () => { platform.clearConfigCache(); return adapters.openConfiguredSecretStore(await platform.loadConfig(root, { env, force: true }), env, 'linux', 'scope'); };
  const receipt = join(platform.productResourcePath(layout, 'installationIdentity'), 'store-use.v1.json');
  return { base, root, data, layout, env, ledger, global, machine, journal, receipt, start, stop, review, seen, version, decisions, events, waiting, open };
}
/** The file edit stands for time passing: this case is about the waiting records, not about the backup. */
const reconfigure = async (f: Installation) => {
  const path = join(f.root, '.deckent/config.json');
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), backup: { schedule: 'off' } })); platform.clearConfigCache();
};
/** A pipe, an AI marker and an MCP caller are refused without a record; a missing permission is refused with one. Nothing else changes. */
async function onlyThePerson(f: Installation, work: () => Promise<unknown>, denied: string, action: string) {
  const waiting = await f.waiting(), witness = { code: 'AUTHORITY_WITNESS_REQUIRED' }, files = (await readdir(f.global)).sort();
  vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false); await expect(work()).rejects.toMatchObject(witness);
  vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
  vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await expect(work()).rejects.toMatchObject(witness);
  vi.mocked(platform.automationMarker).mockReturnValue(null);
  await expect(adapters.withMcpPrincipal(work)).rejects.toMatchObject(witness); expect(await f.waiting()).toBe(waiting);
  const policy = platform.productResourcePath(f.layout, 'policy'), granted = await readFile(policy, 'utf8'), document = JSON.parse(granted) as { grants: { resource: { kind: string }; actions: string[] }[] };
  await writeFile(policy, JSON.stringify({ ...document, grants: document.grants.filter(row => !(row.resource.kind === 'secret' && row.actions.includes(action))) }));
  await expect(work()).rejects.toMatchObject({ code: denied });
  await writeFile(policy, granted); expect(await f.waiting()).toBe(waiting + 1); expect((await readdir(f.global)).sort()).toEqual(files);
}
/** Changes the signed machine record the way an earlier build or an earlier moment could have written it. */
async function resign(f: Installation, change: (state: Record<string, unknown>) => void) {
  const { state } = JSON.parse(await readFile(f.journal, 'utf8')) as { state: Record<string, unknown> }, purpose = 'personal-store-trust.v1';
  change(state);
  const authority = platform.createHmacIntegrity(purpose, await readFile(f.journal.replace(/json$/u, 'key')));
  await writeFile(f.journal, platform.serializeJsonDocument({ state, mac: authority.sign(platform.serializeJsonDocument(state)) }), { mode: 0o600 });
}
type Installation = Awaited<ReturnType<typeof installation>>;
const refusal = (reason: string) => ({ code: 'SECRET_STORE_TRUST_REQUIRED', params: { reason } });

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

  it('many passphrase changes on the old ledger fill a bounded list: the next one is refused by name, the store stays open and the upgrade still settles all', async () => {
    const f = await installation({ files: 'none', ledger: 'old', backup: 'before-upgrade' }), set = (value: string) => setConfiguredSecret(f.root, { schemaVersion: 1, scopeId: 'scope', name: 'BACKUP_PASSPHRASE', value }, { env: f.env });
    await f.review();
    for (let count = 1; count < 12; count++) await set(PHRASE);
    expect(await f.waiting()).toBe(12);
    await expect(set('another')).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(await f.waiting()).toBe(12); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    // A store decision keeps its own place in the full list.
    await unlink(join(f.global, 'secrets.key'));
    expect(await f.review(true, 'start-empty')).toBe('accepted'); expect(await f.waiting()).toBe(13);
    await expect(f.start()).rejects.toMatchObject({ code: 'BACKUP_SCHEDULE_SECRET_REQUIRED' }); await reconfigure(f); await f.stop(await f.start());
    expect(await f.waiting()).toBe(0); expect(await f.decisions()).toEqual(['empty-start', 'set-aside']); expect((await f.events()).filter(event => event.kind === 'secret-change')).toHaveLength(11);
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
    expect(f.seen.at(-1)).toMatchObject({ empty: true, resuming: true }); expect(await f.waiting()).toBe(1);
    await f.stop(await f.start()); expect(await f.decisions()).toEqual(['empty-start']);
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

  it.each([['pair', 'unadopted'], ['none', 'unwritten']] as const)('an installation on another store reviews the encrypted one (%s) before the switch', async (files, reason) => {
    const f = await installation({ files, ledger: 'new', store: 'core.secret-store.env@1' });
    expect(await f.review()).toBe('other'); expect(await f.review(true, 'default')).toBe('other');
    const refused = await adapters.openRegisteredSecretStore(STORE, platform.secretHostEnvironment(f.env, f.root, 'scope'), 'linux').listNames().catch(error => error);
    expect(refused).toMatchObject(refusal(reason));
    expect(refused.message).toContain(`deckent secret store --to ${STORE} --scope scope`);
    const leftover = await inspectConfiguredSecretInventory(f.root, 'scope', false, { env: f.env }).catch(error => error);
    expect(leftover).not.toBeInstanceOf(Error);
    expect(await f.review(true, 'switch')).toBe('accepted');
    await f.stop(await f.start());
    await adapters.openRegisteredSecretStore(STORE, platform.secretHostEnvironment(f.env, f.root, 'scope'), 'linux').set('NEW', 'value');
  });

  it('an installation with no selection reviews the encrypted store only when its first key would select it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new', store: null });
    expect(await f.review()).toBe('other');
    expect(await f.review(true, 'default')).toBe('accepted');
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
    for (const receipt of [null, 'damaged', JSON.stringify({ schemaVersion: 1, scopeId: 'scope', root: platform.sha256(f.global) })]) {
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
    await Promise.all(names.map((name, index) => stores[index % 2]!.set(name, name)));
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

  it.each(['old copy', 'changed file', 'missing key', 'replaced key', 'changed record', 'missing record', 'unfinished write'] as const)('a store its signed record does not prove current (%s) cannot be joined; it may only be left behind, and then the others join the new one', async broken => {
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
    if (broken === 'unfinished write') await resign(f, state => { state['pending'] = 'initializing'; });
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

  it.each(['receipt', 'damaged receipt', 'moved folder'] as const)('an installation whose own proof is gone while the store is still proven current (%s) confirms it again and keeps every key', async lost => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await f.review(); await (await f.open()).set('KEPT', 'value');
    if (lost === 'receipt') await unlink(f.receipt);
    if (lost === 'damaged receipt') await writeFile(f.receipt, JSON.stringify({ schemaVersion: 1, scopeId: 'scope', root: platform.sha256('/other') }));
    if (lost === 'moved folder') await resign(f, state => { (state['owners'] as { context: string }[])[0]!.context = 'e'.repeat(64); });
    await expect(f.open().then(store => store.listNames())).rejects.toMatchObject(refusal('other-owner'));
    await expect(f.review(true, 'start-empty')).rejects.toMatchObject(refusal('other-owner'));
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ join: true, others: [] });
    expect(await (await f.open()).listNames()).toEqual(['BACKUP_PASSPHRASE', 'KEPT']);
    expect((JSON.parse(await readFile(f.journal, 'utf8')) as { state: { owners: unknown[] } }).state.owners).toHaveLength(1);
  });

  it('a subscription sign-in of the first installation stays its own and does not block joining', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }), binding = join(f.global, 'personal-store-binding.v1.json');
    await f.review(); await writeFile(binding, '{"of":"first"}', { mode: 0o600 });
    await resign(f, state => { (state['current'] as { binding: string }).binding = platform.sha256('{"of":"first"}'); });
    expect(await second.review()).toBe('accepted'); await (await second.open()).set('SECOND', 'value');
    expect(await readFile(binding, 'utf8')).toBe('{"of":"first"}'); expect(await (await f.open()).get('SECOND')).toBe('value');
  });

  it('the earlier single-owner record still opens for its owner, who completes it; a second installation is sent to that owner first', async () => {
    const f = await installation({ files: 'pair', ledger: 'old' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }); await f.review();
    await resign(f, state => {
      const [{ owner, context }] = state['owners'] as [{ owner: string; context: string }], audits = (state['audits'] as { event: unknown }[]).map(row => row.event);
      const { purpose, instance, device, current, adoption, publication, pending } = state;
      for (const name of Object.keys(state)) delete state[name];
      // Exactly the fields and the order the earlier build signed.
      Object.assign(state, { schemaVersion: 1, purpose, instance, context, owner, device, current, adoption, publication, audits, pending });
    });
    const closed = await second.review().catch(error => error); expect(closed).toMatchObject(refusal('owner-first'));
    for (const locale of ['en', 'tr'] as const) expect(closed.localize(locale).message).toContain('deckent secret list');
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE); expect(await f.waiting()).toBe(1);
    expect(await second.review()).toBe('accepted'); await f.stop(await f.start()); expect(await f.decisions()).toEqual(['upgrade']);
  });

  it('the bounded list gives a place only to the first installation whose folder is gone; a former identity of the same folder is replaced', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }), second = await installation({ beside: f, files: 'pair', ledger: 'new' }); await f.review();
    const owners = async () => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: { owners: { path: string }[] } }).state.owners.map(row => row.path);
    const row = (path: string, index: number) => ({ owner: platform.sha256('o' + index), context: platform.sha256('c' + index), installation: platform.sha256('i' + index), path });
    const many = Array.from({ length: 15 }, (_, index) => join(f.base, 'other-' + index)); for (const path of many) await mkdir(path);
    await resign(f, state => { (state['owners'] as unknown[]).push(...many.map(row)); });
    const full = await second.review().catch(error => error); expect(full).toMatchObject(refusal('owners-full'));
    for (const locale of ['en', 'tr'] as const) expect(full.localize(locale).message).toContain('deckent secret store adopt --scope scope');
    for (const index of [4, 7]) await rm(many[index]!, { recursive: true });
    expect(await second.review()).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ replaces: many[4] });
    for (const locale of ['en', 'tr'] as const) expect(storeReviewText(second.seen.at(-1)!, locale).warning).toContain(many[4]); expect(await owners()).toEqual([f.data, ...many.filter((_, index) => index !== 4), second.data]);
    await resign(f, state => { const list = state['owners'] as { owner: string; installation: string }[]; Object.assign(list.at(-1)!, { owner: 'e'.repeat(64), installation: 'd'.repeat(64) }); });
    expect(await second.review()).toBe('accepted'); expect(await owners()).toEqual([f.data, ...many.filter((_, index) => index !== 4), second.data]);
  });

  it('another scope of an installation in the list is refused, with or without its receipt', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' }); await f.review();
    const site = { project: f.root, layout: f.layout, root: f.global, companyId: 'default', env: f.env, installationId: (await new adapters.FileInstallationIdentityStore(f.layout, 2000).loadOrCreate()).installationId };
    await expect(composition.storeMachine(site, 'elsewhere', async () => true).joinable(false)).rejects.toMatchObject({ reason: 'other-scope' });
    // A scope name belongs to its installation: another installation may join whatever its own scope is called.
    const second = await installation({ beside: f, files: 'pair', ledger: 'new' });
    const other = { ...site, project: second.root, layout: second.layout, installationId: (await new adapters.FileInstallationIdentityStore(second.layout, 2000).loadOrCreate()).installationId };
    expect(await composition.storeMachine(other, 'elsewhere', async () => true).joinable(false)).toMatchObject({ others: [f.data] });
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
    type Row = { owner: string; event: { eventId: string } };
    const audits = async () => (JSON.parse(await readFile(f.journal, 'utf8')) as { state: { audits: Row[] } }).state.audits, [kept] = await audits();
    // A former identity of the second installation's folder took a decision that never reached a ledger.
    await resign(f, state => {
      (state['owners'] as unknown[]).push({ owner: '1'.repeat(64), context: '2'.repeat(64), installation: '3'.repeat(64), path: second.data });
      (state['audits'] as Row[]).push({ owner: '1'.repeat(64), event: { ...kept!.event, eventId: randomUUID() } });
    });
    expect(await second.review()).toBe('accepted'); expect((await audits()).map(row => row.owner)).toContain('1'.repeat(64)); expect(await audits()).toHaveLength(3);
    await resign(f, state => {
      const owners = state['owners'] as { owner: string; context: string; installation: string; path: string }[], rows = state['audits'] as Row[];
      while (owners.length < 16) owners.push({ owner: platform.sha256('o' + owners.length), context: platform.sha256('c' + owners.length), installation: platform.sha256('i' + owners.length), path: '/' + String(owners.length).padEnd(4_095, 'p') });
      while (rows.length < 256) rows.push({ owner: owners[rows.length % 16]!.owner, event: { ...kept!.event, eventId: randomUUID() } });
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
    const f = await installation({ files: 'pair', ledger: 'old' }), envelope = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key'), write = platform.writeTextAtomic;
    const early = await readFile(envelope).catch(() => null);
    expect(await f.review()).toBe('accepted'); await f.stop(await f.start());
    await (await f.open()).set('OLD_KEY', 'CANARY-old-value');
    if (lost === 'record') await unlink(f.journal);
    if (lost === 'folder' || lost === 'moved') await rm(join(f.machine, '.deckent-trust'), { recursive: true });
    // Another global folder has neither a record of its own nor this receipt.
    if (lost === 'moved') await writeFile(f.receipt, JSON.stringify({ schemaVersion: 1, scopeId: 'scope', root: platform.sha256('/other') }));
    if (lost === 'key') await unlink(key);
    if (lost === 'first write') {
      // A stop inside the very first write: the signed record says a file is being created and none is trusted.
      for (const name of [envelope, key, f.receipt]) await unlink(name);
      await rm(join(f.machine, '.deckent-trust'), { recursive: true });
      vi.spyOn(platform, 'writeTextAtomic').mockImplementation(async (path, ...rest) => { if (path === envelope) throw new Error('interrupted'); return write(path, ...rest); });
      await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' }); vi.mocked(platform.writeTextAtomic).mockRestore();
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

  it('an interrupted set-aside stays closed at every step and the same command finishes it, with the waiting audit records kept', async () => {
    const f = await installation({ files: 'pair', ledger: 'old' });
    expect(await f.review()).toBe('accepted'); expect(await f.waiting()).toBe(1);
    const early = await readFile(join(f.global, 'secrets.sealed.json')), key = await readFile(join(f.global, 'secrets.key'));
    await unlink(f.receipt); await unlink(join(f.global, 'secrets.key'));
    vi.spyOn(composition, 'claimStoreUse').mockRejectedValueOnce(new Error('interrupted'));
    await expect(f.review(true, 'start-empty')).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    // The person puts the old pair back in between: it is still not adoptable.
    await writeFile(join(f.global, 'secrets.sealed.json'), early, { mode: 0o600 }); await writeFile(join(f.global, 'secrets.key'), key, { mode: 0o600 });
    await expect(f.review()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    expect(await f.review(true, 'start-empty')).toBe('accepted');
    expect(await (await f.open()).listNames()).toEqual([]);
    await f.stop(await f.start()); expect(await f.decisions()).toEqual(['upgrade', 'set-aside']);
  });

  it('start-empty never leaves an adoptable or open store behind', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' });
    await expect(f.review(true, 'start-empty')).rejects.toMatchObject(refusal('unadopted'));
    expect(await f.review()).toBe('accepted'); expect(await f.review(true, 'start-empty')).toBe('current');
    expect(f.seen).toHaveLength(1); expect((await readdir(f.global)).some(name => name.includes('.set-aside.'))).toBe(false);
  });
});
