import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as platform from '#platform/index.js';
import { observeMachine } from '#adapters/core/secret-store/index.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { configuredAttachmentStore, inspectConfiguredInstallationSource } from '#composition/core/scoped-request/index.js';
import { startConfiguredRuntimeService } from '../../../src/index.js';
import { firstRunPolicyTemplate } from '#domain/index.js';
import { ProjectAttachmentApplication } from '#engine/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { legacyEnvelope } from './sealed-codec.js';
import type { StoreDisks } from './store-disks.js';

// The installation states a beta.2.2 customer can bring to this version, with a real identity, policy, ledger, service and store file.
export const STORE = 'core.secret-store.encrypted-file@1', PHRASE = 'CANARY-backup-passphrase', SQLITE = { busyTimeoutMs: 1_000, journalMode: 'wal' as const, durability: 'full' as const };
const realTrust = adapters.machineStoreTrust;
const roots: string[] = [], services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
/** A person at a terminal, and a clean stop of every service and folder of the case. */
export function storeUpgradeCase() {
  beforeEach(() => {
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    vi.spyOn(adapters, 'classifyLocalPeerLaunch').mockResolvedValue('unmarked');
    vi.spyOn(platform, 'automationMarker').mockReturnValue(null);
  });
  afterEach(async () => {
    for (const service of services.splice(0)) { await service.stop(); await service.done; }
    vi.restoreAllMocks(); platform.clearConfigCache();
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });
}
type Files = 'pair' | 'none' | 'envelope' | 'key' | 'binding';
export async function installation(input: Readonly<{ scopes?: readonly string[]; identity?: string; beside?: { base: string; machine: string; global: string }; as?: string; files: Files; ledger: 'old' | 'new' | 'missing'; backup?: 'off' | 'daily' | 'before-upgrade'; store?: string | null; disk?: StoreDisks }>) {
  const base = input.beside?.base ?? await mkdtemp(join(input.disk ? '/dev/shm' : tmpdir(), 'deckent-store-upgrade-')); if (!input.beside) roots.push(base);
  // The product keeps the trust record out of /tmp, so a case with real disk rules lies elsewhere.
  await input.disk?.place(base);
  const own = input.beside && input.as !== '' ? (input.as ?? 'second') + '-' : '';
  const root = join(base, own + 'project'), data = join(base, own + 'data'), machine = join(base, 'machine');
  const env = { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global'), NO_COLOR: '1' };
  const layout = platform.resolveProductLayout({ projectRoot: root, root: data });
  for (const dir of [root, join(root, '.deckent'), data, join(data, 'state'), env.HOME, env.DECKENT_GLOBAL_HOME, machine]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = (path: string, value: unknown) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
  await file(join(root, '.deckent/config.json'), { layout: { root: data }, backup: { schedule: input.backup ?? 'off', retention: 3 },
    cancellation: { maxConcurrentDeliveries: 1 }, cancellationRuntime: { scopeIds: input.scopes ?? ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { identity: { scopeId: 'scope', serviceId: 'backup-host' } }, toolchains: { update: { atStartup: false, intervalMs: 0 } }, ...input.identity ? { installation: { machineIdentity: { source: input.identity } } } : {} });
  await new adapters.FileInstallationIdentityStore(layout, 2000, undefined, input.identity ? { machineIdentity: { source: input.identity } } : {}).loadOrCreate();
  await adapters.openLocalIntegrityAuthority(layout, 'authority.key', true);
  const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: adapters.readLocalOsIdentity(), readToolNames: ['read_file'], scratchToolNames: ['write_scratch'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['edit_file', 'run_shell'], writeOperationId: 'workspace.file.write', shellOperationId: 'shell.execute',
    proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  // Every scoped grant of the first scope for each further one, as `deckent policy` keeps a second scope of one installation.
  await file(platform.productResourcePath(layout, 'policy'), { ...template.policy, grants: template.policy.grants.map(grant => Array.isArray(grant.scopes) ? { ...grant, scopes: input.scopes ?? ['scope'] } : grant) }); await file(platform.productResourcePath(layout, 'bindings'), template.bindings);
  const ledger = platform.productResourcePath(layout, 'ledger');
  openSqliteLedger(ledger, SQLITE).close(); await chmod(ledger, 0o600);
  // The project identity and the scope's company pin exist before the upgrade, as in a used installation.
  if (input.disk) {
    const { sys } = input.disk;
    vi.spyOn(adapters, 'machineStoreTrust').mockImplementation(value => realTrust(value, { home: machine, async unsafeStoreDirectory() { return null; }, sys }));
  } else if (!input.beside) vi.spyOn(adapters, 'machineStoreTrust').mockImplementation(value => realTrust(value, { home: machine, async unsafeStoreDirectory() { return null; },
    async observe(site) { return { device: '1', machine: (await observeMachine(site)).machineDigest, disk: platform.sha256(site.layout.root), store: 'c'.repeat(64), mounts: await readFile('/proc/self/mountinfo', 'utf8') }; } }));
  const { start, stop } = handle({ root, env, layout, global: env.DECKENT_GLOBAL_HOME, machine });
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
  if (!input.beside) await file(join(global, 'config.json'), { identity: { profile: { id: 'core:solo', version: 1 } }, ...store === null ? {} : { secrets: { store } } });
  platform.clearConfigCache();
  return { base, data, machine, ...handle({ root, env, layout, global, machine }) };
}
type Place = { root: string; env: Record<string, string>; layout: platform.ProductLayout; global: string; machine: string; scope?: string; installationLayout?: platform.ProductLayout };
/** What a person and the product do in one project folder. */
function handle({ root, env, layout, global, machine, scope = 'scope', installationLayout = layout }: Place) {
  const ledger = platform.productResourcePath(layout, 'ledger');
  const start = async (extra: Record<string, string> = {}) => {
    platform.clearConfigCache();
    const service = await startConfiguredRuntimeService(root, { async onPage() {}, async onError() {} }, { env: { ...env, ...extra } });
    services.push(service); return service;
  };
  const stop = async (service: Awaited<ReturnType<typeof start>>) => { await service.stop(); await service.done; services.splice(services.indexOf(service), 1); };
  const seen: Parameters<Parameters<typeof reviewStore>[3]>[0][] = [];
  const review = (answer = true, intent?: Parameters<typeof reviewStore>[4], as = scope) => { platform.clearConfigCache(); return reviewStore(root, as, { env }, async value => { seen.push(value); return answer; }, intent); };
  const version = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('PRAGMA user_version').get()!['user_version']; } finally { db.close(); } };
  const decisions = async (as = scope) => {
    const audit = await adapters.openSqliteAuditStore(ledger, SQLITE, 'forbid');
    try { return audit.page(as, 0, 1_000).map(row => row.event).filter(event => event.subject.kind === 'store-trust').map(event => (event.subject as { action: string }).action); } finally { audit.close(); }
  };
  const events = async (as = scope) => {
    const audit = await adapters.openSqliteAuditStore(ledger, SQLITE, 'forbid');
    try { return audit.page(as, 0, 1_000).map(row => row.event.subject as unknown as { kind: string; [key: string]: unknown }); } finally { audit.close(); }
  };
  const eventIds = async (as = scope) => {
    const audit = await adapters.openSqliteAuditStore(ledger, SQLITE, 'forbid');
    try { return audit.page(as, 0, 1_000).map(row => row.event.eventId); } finally { audit.close(); }
  };
  const journal = join(machine, '.deckent-trust', platform.sha256(global), 'personal-store-trust.v1.json');
  const waiting = async () => (JSON.parse(await readFile(journal, 'utf8')) as { state: { audits?: unknown[] | null } }).state.audits?.length ?? 0;
  const open = async (as = scope) => { platform.clearConfigCache(); return adapters.openConfiguredSecretStore(await platform.loadConfig(root, { env, force: true }), env, 'linux', as); };
  const receipt = join(platform.productResourcePath(installationLayout, 'installationIdentity'), 'store-use.v1.json');
  return { root, scope, layout, env, ledger, global, machine, journal, receipt, start, stop, review, seen, version, decisions, events, eventIds, waiting, open };
}
/** The data folder moves with its disk to another path; the project's settings follow it. */
export async function moved(f: Installation) {
  const path = f.layout.bootstrapConfigPath, config = JSON.parse(await readFile(path, 'utf8')) as object, data = f.data + '-moved';
  await rename(f.data, data); await writeFile(path, JSON.stringify({ ...config, layout: { root: data } })); platform.clearConfigCache();
  return { ...f, data, ...handle({ root: f.root, env: f.env, global: f.global, machine: f.machine, layout: platform.resolveProductLayout({ projectRoot: f.root, root: data }) }) };
}
/** The same project reached by another name of its global folder. */
export function renamed<T extends Project>(f: T, name: string): T {
  platform.clearConfigCache();
  return { ...f, ...handle({ root: f.root, env: { ...f.env, DECKENT_GLOBAL_HOME: name }, layout: f.layout, global: f.global, machine: f.machine, scope: f.scope }), receipt: f.receipt };
}
export type Installation = Awaited<ReturnType<typeof installation>>;
export type Project = ReturnType<typeof handle>;
/** A second project folder attached to `f` through the real registration, installer and context; it keeps its own ledger and has no installation identity. */
export async function attach(f: Installation, input: Readonly<{ ledger: 'old' | 'new'; backup?: 'off' | 'daily' | 'before-upgrade' }> = { ledger: 'new' }, scope = 'attached'): Promise<Project> {
  const root = join(f.base, 'attached'), options = { env: f.env }; await mkdir(root, { mode: 0o700 });
  const make = async (target: string) => {
    const config = await adapters.readAttachmentBootstrapConfig(target, options), store = configuredAttachmentStore(config, options);
    return new ProjectAttachmentApplication({ store, ...adapters.localProjectAttachmentPorts(config, options, store), authorize: async () => {},
      source: (source, sourceScope, actor) => inspectConfiguredInstallationSource(source, sourceScope, actor, options),
      install: (attachment, identity) => applyPolicyTemplateInstallation(target, attachment.scopeId, options, { attachment, identity }) });
  };
  const source = await make(f.root);
  await source.register(f.root, 'scope', (await source.registrationPreview(f.root, 'scope')).planDigest);
  const target = await make(root); await target.apply(scope, (await target.preview(scope)).planDigest, randomUUID());
  platform.clearConfigCache();
  const { productLayout: layout } = await platform.loadConfig(root, { env: f.env, force: true }), path = layout.bootstrapConfigPath, config = JSON.parse(await readFile(path, 'utf8')) as object;
  const configure = (schedule: string) => writeFile(path, JSON.stringify({ ...config, backup: { schedule, retention: 3 }, cancellation: { maxConcurrentDeliveries: 1 },
    cancellationRuntime: { scopeIds: [scope], pollIntervalMs: 1000, failureBackoffMs: 1000 }, service: { identity: { scopeId: scope, serviceId: 'attached-host' } }, toolchains: { update: { atStartup: false, intervalMs: 0 } } }));
  const project = handle({ root, env: f.env, layout, global: f.global, machine: f.machine, scope, installationLayout: f.layout });
  await configure('off'); await project.stop(await project.start());
  await configure(input.backup ?? 'off'); platform.clearConfigCache();
  if (input.ledger === 'old') { const db = new DatabaseSync(project.ledger); db.exec(DOWNGRADE_TO_V75_LEDGER_SQL); db.close(); }
  return project;
}
/** A pipe, an AI marker and an MCP caller are refused without a record; a missing permission is refused with one. Nothing else changes. */
export async function onlyThePerson(f: Installation, work: () => Promise<unknown>, denied: string, action: string) {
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
export async function resign(f: Pick<Installation, 'journal'>, change: (state: Record<string, unknown>) => void) {
  const { state } = JSON.parse(await readFile(f.journal, 'utf8')) as { state: Record<string, unknown> }, purpose = 'personal-store-trust.v1';
  change(state);
  const authority = platform.createHmacIntegrity(purpose, await readFile(f.journal.replace(/json$/u, 'key')));
  await writeFile(f.journal, platform.serializeJsonDocument({ state, mac: authority.sign(platform.serializeJsonDocument(state)) }), { mode: 0o600 });
}
export const refusal = (reason: string) => ({ code: 'SECRET_STORE_TRUST_REQUIRED', params: { reason } });
