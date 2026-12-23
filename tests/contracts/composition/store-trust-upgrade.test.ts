import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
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
async function installation(input: Readonly<{ beside?: { base: string; machine: string; global: string }; files: Files; ledger: 'old' | 'new' | 'missing'; backup?: 'off' | 'daily' | 'before-upgrade'; store?: string | null }>) {
  const base = input.beside?.base ?? await mkdtemp(join(tmpdir(), 'deckent-store-upgrade-')); if (!input.beside) roots.push(base);
  const own = input.beside ? 'second-' : '';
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
    async observe() { return { device: '1', machine: 'a'.repeat(64), disk: 'b'.repeat(64) }; } }));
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
  return { base, root, layout, env, ledger, global, machine, journal, receipt, start, stop, review, seen, version, decisions, events, waiting, open };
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

  it('a second real installation on one store is told the store is not its own and can never leave the first one\'s store behind', async () => {
    const f = await installation({ files: 'pair', ledger: 'new' });
    expect(await f.review()).toBe('accepted');
    const second = await installation({ beside: f, files: 'pair', ledger: 'new' }), record = await readFile(f.journal), before = (await readdir(f.global)).sort();
    const closed = await second.open().then(store => store.listNames()).catch(error => error);
    expect(closed).toMatchObject(refusal('other-owner'));
    for (const locale of ['en', 'tr'] as const) { expect(closed.localize(locale).message).toContain('--project --scope scope'); expect(closed.localize(locale).message).not.toContain('start-empty'); }
    await expect(second.review()).rejects.toMatchObject(refusal('other-owner'));
    for (const receipt of [null, 'damaged', JSON.stringify({ schemaVersion: 1, scopeId: 'scope', root: platform.sha256(f.global) })]) {
      if (receipt !== null) await writeFile(second.receipt, receipt, { mode: 0o600 });
      await expect(second.review(true, 'start-empty')).rejects.toMatchObject(refusal('other-owner'));
    }
    expect(second.seen).toEqual([]); expect(await readFile(f.journal)).toEqual(record); expect((await readdir(f.global)).sort()).toEqual(before);
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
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

  it.each(['record', 'folder', 'moved', 'receipt', 'key', 'rolled back', 'first write'] as const)('a store its proof no longer opens (%s) is left behind unopened and an empty one starts by one decision', async lost => {
    const f = await installation({ files: 'pair', ledger: 'old' }), envelope = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key'), write = platform.writeTextAtomic;
    const early = await readFile(envelope).catch(() => null);
    expect(await f.review()).toBe('accepted'); await f.stop(await f.start());
    await (await f.open()).set('OLD_KEY', 'CANARY-old-value');
    if (lost === 'record') await unlink(f.journal);
    if (lost === 'folder') await rm(join(f.machine, '.deckent-trust'), { recursive: true });
    if (lost === 'receipt') await unlink(f.receipt);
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
    if (lost === 'moved') await writeFile(f.receipt, JSON.stringify({ schemaVersion: 1, scopeId: 'scope', root: platform.sha256('/other') }));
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
    await unlink(f.receipt);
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
