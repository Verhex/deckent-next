import { RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
import { FIRST_RUN_POLICY_TEMPLATE_VERSION } from '#domain/index.js';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { createConnection } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unsetRunnerMarkers } from '../support/person-env.js';
import { clearConfigCache, formatHumanError, globalConfigOptions, type DeckentError, productResourcePath, resolveGlobalConfigPaths, resolveProductLayout, withConfigWriteLock } from '#platform/index.js';
import { createFileSecretStore, encodeServiceFrame, registerProviderConfig } from '#adapters/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { createConfiguredRuntimeClient, startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { withMcpPrincipal } from '#adapters/index.js';
import { createTerminalRuntimeClient } from '../support/terminal-runtime-client.js';
import { terminalRawFrame } from '../support/terminal-raw-frame.js';
import { withGlobalFolder } from '../support/global-folder.js';
import { replaceFolder } from '../support/target-swap.js';
import { prepareProviderSecret } from '#composition/core/model-connect/index.js';

// SECRET-WRITE (owner 2026-09-29, SECRET-K1 §5 option A + S3 = service socket): a secret change goes through the runtime service; the socket
// peer is the principal; the `secret`/`set|delete` policy cell decides it; every decision is a sealed `secret-change` audit event in the
// installation's ledger before any write; the value never reaches the ledger, an error or the service's output. Synthetic canaries only.
// SEC-1 (owner A48-D5): a secret change also needs the service-held terminal witness, so the owner's client here is a real PTY peer
// (`createTerminalRuntimeClient`); the same calls from a plain SDK process or the MCP actor are refused before anything is touched.
registerProviderConfig(); // as every composed entry does before configuration is loaded (the `secrets` section is registered there)
const CANARY = 'synthetic-canary-5c7a1e-not-a-real-key';
const me = { issuer: hostname(), subject: String(userInfo().uid) };
const colleague = { issuer: 'idp.example', subject: 'colleague' };
const roots: string[] = [];
const services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const service of services.splice(0)) { await service.stop().catch(() => undefined); await service.done.catch(() => undefined); }
  clearConfigCache();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const secretGrant = (effect: 'allow' | 'deny' | 'require-approval', principals: readonly { issuer: string; subject: string }[] = [me],
  actions: 'all' | readonly string[] = ['set', 'delete'], ids: 'all' | readonly string[] = 'all') =>
  ({ id: `secret-${effect}`, effect, actions, scopes: ['installation'], principals, resource: { kind: 'secret', ids } });

async function fixture(input: { readonly backend?: 'file' | 'env'; /** The project's `.deckent` is the global folder too. */ readonly oneFile?: true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-write-')); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home');
  await mkdir(project, { recursive: true }); await mkdir(home, { mode: 0o700 });
  const env: Record<string, string> = { HOME: home, PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...(input.oneFile ? { DECKENT_GLOBAL_HOME: join(project, '.deckent') } : {}) };
  // A fresh installation: `deckent init policy` (first-run template v3) is the only authority document.
  await applyPolicyTemplateInstallation(project, 'installation');
  // The service's own bounded limits (as every service fixture); the layout stays the default one under the project.
  await writeFile(join(project, '.deckent', 'config.json'), JSON.stringify({
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['installation'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { inputMaxBytes: 262144, responseMaxBytes: 65536, maxConnections: 8, maxConcurrentRequests: 8, maxConcurrentExecutions: 2,
      headerTimeoutMs: 1000, responseTimeoutMs: 10000, shutdownGraceMs: 50 } }), { mode: 0o600 });
  const globalPath = resolveGlobalConfigPaths(env).platformPath, globalRoot = dirname(globalPath);
  await mkdir(globalRoot, { recursive: true, mode: 0o700 }); await chmod(globalRoot, 0o700);
  if ((input.backend ?? 'file') === 'file') await writeFile(globalPath, JSON.stringify({ ...(input.oneFile ? JSON.parse(await readFile(globalPath, 'utf8')) as object : {}), secrets: { store: 'core.secret-store.file@1' } }), { mode: 0o600 });
  // The ledger as every service fixture creates it (the service upgrades, it does not create one).
  (await openConfiguredAttemptStore(project, { env })).store.close(); clearConfigCache();
  const layout = resolveProductLayout({ projectRoot: project });
  const policyPath = productResourcePath(layout, 'policy'), ledger = productResourcePath(layout, 'ledger');
  const output: string[] = [];
  const service = await startConfiguredRuntimeService(project, { async onPage(...args: unknown[]) { output.push(JSON.stringify(args)); },
    async onError(...args: unknown[]) { output.push(JSON.stringify(args)); } }, { env });
  services.push(service);
  const client = createTerminalRuntimeClient(project, { env }), sdk = createConfiguredRuntimeClient(project, { env });
  const file = createFileSecretStore({ root: globalRoot, platform: 'linux' });
  const audit = () => {
    const db = new DatabaseSync(ledger, { readOnly: true });
    try {
      return db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => (JSON.parse(String(row['record'])) as
        { event: { scopeId: string; principal: unknown; policyRevision: string; subject: Record<string, unknown> } }).event);
    } finally { db.close(); }
  };
  const replacePolicy = async (grants: readonly unknown[]) => {
    const policy = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { id: string }[] };
    await writeFile(policyPath, JSON.stringify({ ...policy, revision: `edited-${grants.length}`,
      grants: [...policy.grants.filter(grant => grant.id !== 'first-run-secret-store' && !grant.id.startsWith('secret-')), ...grants] }), { mode: 0o600 });
  };
  /** Every byte the installation and the service left behind: ledger files, the policy/bindings documents and the service's output. */
  const scanForCanary = async () => {
    const hits: string[] = [];
    for (const name of await readdir(dirname(ledger))) {
      if (!name.startsWith(ledger.split('/').at(-1)!)) continue;
      // SQLite unlinks -wal/-shm when its last connection closes; a companion gone after readdir left nothing behind (no bytes to scan).
      const bytes = await readFile(join(dirname(ledger), name)).catch((error: unknown) => {
        if ((error as { code?: unknown }).code === 'ENOENT' && name !== ledger.split('/').at(-1)) return null; throw error; });
      if (bytes?.includes(Buffer.from(CANARY))) hits.push(name);
    }
    if (JSON.stringify(audit()).includes(CANARY)) hits.push('audit-view');
    if (output.join('\n').includes(CANARY)) hits.push('service-output');
    return hits;
  };
  return { project, home, env, globalRoot, client, sdk, file, audit, replacePolicy, scanForCanary, output, endpoint: service.endpoint };
}
const changes = (events: readonly { subject: Record<string, unknown> }[]) => events.filter(event => event.subject['kind'] === 'secret-change').map(event => event.subject);

describe.skipIf(process.platform !== 'linux')('secret set/delete through the runtime service (SECRET-WRITE)', () => {
  it('protocol v18 only: a v17 setSecret envelope gets only the typed version refusal on the real service; nothing stored, nothing audited', async () => {
    const f = await fixture();
    const raw = createConnection(f.endpoint); raw.on('error', () => undefined);
    await new Promise<void>((resolve, reject) => { raw.once('connect', resolve); raw.once('error', reject); });
    const received: Buffer[] = []; raw.on('data', chunk => { received.push(chunk as Buffer); });
    const closed = new Promise<void>(resolve => raw.once('close', () => resolve()));
    raw.end(encodeServiceFrame({ schemaVersion: 17, requestId: 'v17-secret', operation: 'setSecret', delivery: { maxResultBytes: 4096 },
      input: { schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY } }, 262144));
    await closed;
    expect(JSON.parse(Buffer.concat(received).subarray(4).toString('utf8'))).toEqual({ schemaVersion: 17, requestId: 'v17-secret', ok: false,
      error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', category: 'error', params: { service: RUNTIME_SERVICE_SCHEMA_VERSION, client: 17 } } }); // v33: only the typed refusal, nothing of the value
    expect(await f.file.listNames()).toEqual([]);
    expect(changes(f.audit())).toEqual([]);
    expect(await f.scanForCanary()).toEqual([]);
    // The same change at v18 (the current client) is admitted.
    expect(await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY })).toMatchObject({ action: 'set' });
  });

  it('v35: a caller on another global folder, or one that names none, is refused before anything is written; another name of the same folder is accepted', async () => {
    const f = await fixture(), other = join(dirname(f.home), 'other-global'), alias = join(dirname(f.home), 'alias-global');
    await mkdir(other, { mode: 0o700 }); await symlink(f.globalRoot, alias);
    const audited = f.audit().length, env = { ...f.env, DECKENT_GLOBAL_HOME: other };
    const mismatch = { code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH', params: { client: other, service: f.globalRoot } };
    const person = createTerminalRuntimeClient(f.project, { env }), sdk = createConfiguredRuntimeClient(f.project, { env });
    await expect(person.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY })).rejects.toMatchObject(mismatch);
    await expect(person.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN' })).rejects.toMatchObject(mismatch);
    await expect(person.switchSecretStore({ schemaVersion: 1, scopeId: 'installation', to: 'core.secret-store.encrypted-file@1', confirmDowngrade: false })).rejects.toMatchObject(mismatch);
    await expect(sdk.chatTurn({ schemaVersion: 1, scopeId: 'installation', turnId: 'turn', messages: [{ role: 'user', content: 'hi' }] }, () => undefined)).rejects.toMatchObject({ code: mismatch.code });
    unsetRunnerMarkers();
    // Only the person at the terminal is told where the folders lie: a caller without that witness, and MCP even from the terminal, gets the code and its next step.
    const unnamed: unknown[] = [];
    await sdk.chatTurn({ schemaVersion: 1, scopeId: 'installation', turnId: 'turn', messages: [{ role: 'user', content: 'hi' }] }, () => undefined).catch((error: unknown) => unnamed.push(error));
    await sdk.checkGlobalFolder().catch((error: unknown) => unnamed.push(error));
    await withMcpPrincipal(() => sdk.checkGlobalFolder()).catch((error: unknown) => unnamed.push(error));
    expect(unnamed).toHaveLength(3);
    for (const error of unnamed as DeckentError[]) {
      expect(error).toMatchObject({ code: mismatch.code });
      const said = JSON.stringify([error.params, error.message, ...(['en', 'tr'] as const).map(locale => error.localize!(locale))]);
      expect(said).not.toContain(dirname(f.home)); expect(said).toContain('deckent runtime restart'); expect(said).not.toMatch(/\{client\}|\{service\}/u);
    }
    const viaMcp = await terminalRawFrame(f.endpoint, encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'mcp', channel: 'mcp', operation: 'checkGlobalFolder',
      input: await withGlobalFolder({}, env) }, 262144));
    expect(JSON.parse(viaMcp!.subarray(4).toString('utf8'))).toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'mcp', ok: false, error: { code: mismatch.code, category: 'config' } });
    for (const globalFolder of [undefined, null, { path: f.globalRoot }, { path: f.globalRoot, file: '1:1' }]) {
      const answer = await terminalRawFrame(f.endpoint, encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'unnamed', operation: 'setSecret', delivery: { maxResultBytes: 4096 },
        input: { schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY, ...(globalFolder === undefined ? {} : { globalFolder }) } }, 262144));
      expect(JSON.parse(answer!.subarray(4).toString('utf8'))).toMatchObject({ ok: false, error: { code: mismatch.code } });
    }
    expect(await f.file.listNames()).toEqual([]); expect(await readdir(other)).toEqual([]);
    expect(f.audit()).toHaveLength(audited); expect(await f.scanForCanary()).toEqual([]);
    // A mismatch never blocks the restart that cures it, nor a project-only read.
    await expect(sdk.describeService()).resolves.toMatchObject({ schemaVersion: 1 });
    await createTerminalRuntimeClient(f.project, { env: { ...f.env, DECKENT_GLOBAL_HOME: alias } }).setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY });
    expect(await f.file.listNames()).toEqual(['PROVIDER_TOKEN']);
  });
  it('a folder exchanged at the same path after the preview is refused at the service; nothing is written to either folder or audited', async () => {
    const f = await fixture(), before = await readdir(f.globalRoot), audited = f.audit().length;
    const selected = await globalConfigOptions({ env: f.env }), client = createConfiguredRuntimeClient(f.project, selected);
    await client.checkGlobalFolder();
    const input = await withGlobalFolder({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY }, f.env);
    const previous = replaceFolder(f.globalRoot);
    // The client notices before it sends; a request already on its way carries the previewed folder's identity, which the service does not have.
    await expect(client.checkGlobalFolder()).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
    unsetRunnerMarkers();
    const answer = await terminalRawFrame(f.endpoint, encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'sent', operation: 'setSecret', delivery: { maxResultBytes: 4096 }, input }, 262144));
    expect(JSON.parse(answer!.subarray(4).toString('utf8'))).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH' } });
    for (const folder of [f.globalRoot, previous]) expect(await readdir(folder)).toEqual(before);
    expect(f.audit()).toHaveLength(audited);
  });
  it('a key preparation whose service runs on another global folder selects no store there and records nothing; on the same folder it is ready', async () => {
    const f = await fixture(), other = join(dirname(f.home), 'other-global');
    await mkdir(other, { mode: 0o700 });
    const audited = f.audit().length, person = { attest: async () => true };
    expect(await prepareProviderSecret(f.project, 'installation', { env: { ...f.env, DECKENT_GLOBAL_HOME: other } }, person))
      .toEqual({ state: 'refused', backend: null, code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH' }); // this process has no terminal, so no folder is named
    expect(await readdir(other)).toEqual([]); expect(f.audit()).toHaveLength(audited);
    expect(await prepareProviderSecret(f.project, 'installation', { env: f.env }, person)).toEqual({ state: 'ready', backend: 'core.secret-store.file@1' });
  });
  it('v35, one config file for project and installation: another name of that folder is accepted, another folder is refused by the service', async () => {
    const f = await fixture({ oneFile: true }), other = join(dirname(f.home), 'other-global'), alias = join(dirname(f.home), 'alias-global');
    await mkdir(other, { mode: 0o700 }); await symlink(f.globalRoot, alias);
    const key = { schemaVersion: 1 as const, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY }, before = await readdir(f.globalRoot), audited = f.audit().length;
    // On another folder the shared file is only this caller's project config, which may not hold the store choice: its own client stops first.
    await expect(createTerminalRuntimeClient(f.project, { env: { ...f.env, DECKENT_GLOBAL_HOME: other } }).setSecret(key)).rejects.toMatchObject({ code: 'CONFIG_VALIDATION' });
    unsetRunnerMarkers();
    const answer = await terminalRawFrame(f.endpoint, encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'other', operation: 'setSecret', delivery: { maxResultBytes: 4096 },
      input: await withGlobalFolder(key, { ...f.env, DECKENT_GLOBAL_HOME: other }) }, 262144));
    expect(JSON.parse(answer!.subarray(4).toString('utf8'))).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH', params: { client: other, service: f.globalRoot } } });
    expect(await f.file.listNames()).toEqual([]); expect(await readdir(other)).toEqual([]);
    expect(await readdir(f.globalRoot)).toEqual(before); expect(f.audit()).toHaveLength(audited);
    await createTerminalRuntimeClient(f.project, { env: { ...f.env, DECKENT_GLOBAL_HOME: alias } }).setSecret(key);
    expect(await f.file.listNames()).toEqual(['PROVIDER_TOKEN']); expect(await readdir(other)).toEqual([]);
  });


  it('SEC-1: the same set and delete from a plain SDK process or the MCP actor are refused without the terminal witness; nothing decided, audited or stored', async () => {
    const f = await fixture();
    await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME', value: CANARY });
    const before = changes(f.audit());
    for (const call of [() => f.sdk.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PLANTED', value: CANARY }),
      () => f.sdk.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME' }),
      () => withMcpPrincipal(() => f.sdk.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PLANTED', value: CANARY })),
      () => withMcpPrincipal(() => f.sdk.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME' }))]) {
      const refused = await call().then(() => null, (error: unknown) => error);
      expect(refused).toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
      expect(JSON.stringify(refused)).not.toContain(CANARY);
    }
    expect(await f.file.listNames()).toEqual(['KEEP_ME']);
    expect(changes(f.audit())).toEqual(before);
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('fresh install (template v3): the owner sets and deletes a secret over the socket; audited before each write; the value is only in the store', async () => {
    const f = await fixture();
    const set = await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY });
    expect(set).toEqual({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', action: 'set', backend: 'core.secret-store.file@1', removed: null });
    expect(await f.file.get('PROVIDER_TOKEN')).toBe(CANARY);
    expect((await stat(join(f.globalRoot, 'secrets.json'))).mode & 0o777).toBe(0o600);
    const removed = await f.client.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN' });
    expect(removed).toMatchObject({ action: 'delete', removed: true });
    expect(await f.client.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN' })).toMatchObject({ removed: false });
    expect(await f.file.listNames()).toEqual([]);
    const events = f.audit();
    expect(changes(events)).toEqual(['set', 'delete', 'delete'].map(action => ({ kind: 'secret-change', action, name: 'PROVIDER_TOKEN',
      backend: 'core.secret-store.file@1', decision: { effect: 'allow', ruleId: 'first-run-secret-store' } })));
    // The principal is the socket peer (never a request field); the policy revision is the template's.
    expect(events[0]).toMatchObject({ scopeId: 'installation', principal: me, policyRevision: expect.stringContaining(`first-run-template-v${FIRST_RUN_POLICY_TEMPLATE_VERSION}`) });
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('an existing policy without the grant (a v1 install), another principal\'s grant, or a deny: typed refusal with the grant hint, nothing written, the refusal audited', async () => {
    const f = await fixture();
    await f.replacePolicy([]);
    const refused = await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'OPENAI_API_KEY', value: CANARY }).then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ code: 'SECRET_CHANGE_DENIED', params: { action: 'set', name: 'OPENAI_API_KEY' } });
    // The hint's data (action and name) travels as parameters; the catalog text names the exact grant to add (i18n delta, lead-owned) and
    // the error redactor must leave it readable (a name like OPENAI_API_KEY followed by a space would mask the next word).
    const text = formatHumanError(refused as Parameters<typeof formatHumanError>[0], { locale: 'en', env: {}, isTTY: false });
    expect(text).not.toContain('[REDACTED]'); expect(text).toContain('SECRET_CHANGE_DENIED');
    expect(JSON.stringify(refused)).not.toContain(CANARY); expect(text).not.toContain(CANARY);
    await f.replacePolicy([secretGrant('allow', [colleague])]);
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'OPENAI_API_KEY', value: CANARY })).rejects.toMatchObject({ code: 'SECRET_CHANGE_DENIED' });
    await f.replacePolicy([secretGrant('allow'), secretGrant('deny', [me], ['delete'], ['KEEP_ME'])]);
    await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME', value: CANARY });
    await expect(f.client.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME' })).rejects.toMatchObject({ code: 'SECRET_CHANGE_DENIED', params: { action: 'delete' } });
    await f.replacePolicy([secretGrant('require-approval')]);
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'OTHER', value: CANARY })).rejects.toMatchObject({ code: 'POLICY_APPROVAL_UNSUPPORTED' });
    expect(await f.file.listNames()).toEqual(['KEEP_ME']);
    expect(changes(f.audit()).map(subject => [subject['action'], subject['name'], subject['decision']])).toEqual([
      ['set', 'OPENAI_API_KEY', { effect: 'deny', ruleId: null }], ['set', 'OPENAI_API_KEY', { effect: 'deny', ruleId: null }],
      ['set', 'KEEP_ME', { effect: 'allow', ruleId: 'secret-allow' }], ['delete', 'KEEP_ME', { effect: 'deny', ruleId: 'secret-deny' }],
      ['set', 'OTHER', { effect: 'require-approval', ruleId: 'secret-require-approval' }]]);
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('the environment backend stays read-only: a typed refusal before any decision or audit', async () => {
    const f = await fixture({ backend: 'env' });
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY }))
      .rejects.toMatchObject({ code: 'SECRET_STORE_READ_ONLY', params: { backend: 'core.secret-store.env@1' } });
    await expect(f.client.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN' })).rejects.toMatchObject({ code: 'SECRET_STORE_READ_ONLY' });
    expect(changes(f.audit())).toEqual([]);
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('concurrent sets through the service lose nothing (the store\'s write lock); a held lock is a typed refusal after the audited intent', async () => {
    const f = await fixture();
    const names = ['A_ONE', 'A_TWO', 'A_THREE', 'A_FOUR'];
    await Promise.all(names.map((name, index) => f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name, value: `${CANARY}-${index}` })));
    expect(await f.file.listNames()).toEqual([...names].sort());
    for (const [index, name] of names.entries()) expect(await f.file.get(name)).toBe(`${CANARY}-${index}`);
    const held = await withConfigWriteLock(join(f.globalRoot, 'secrets.json'), () =>
      f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'LOCKED', value: CANARY }).then(() => null, (error: unknown) => error), 10_000);
    expect(held).toMatchObject({ code: 'CONFIG_WRITE_LOCKED' });
    expect(await f.file.get('LOCKED')).toBeUndefined();
    expect(changes(f.audit()).filter(subject => subject['name'] === 'LOCKED')).toHaveLength(1);
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('the client refuses a malformed name or an empty/oversized value before anything is sent', async () => {
    const f = await fixture();
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'lower', value: CANARY })).rejects.toMatchObject({ code: 'SECRET_NAME_INVALID' });
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'A', value: '' })).rejects.toMatchObject({ code: 'SECRET_VALUE_INVALID' });
    await expect(f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'A', value: 'é'.repeat(40_000) })).rejects.toMatchObject({ code: 'SECRET_VALUE_INVALID' });
    expect(changes(f.audit())).toEqual([]);
  }, 60_000);

  // SECRET-BOUNDS (Astra 2185 R6): the answer of a change is known before the change (scope, name, action, backend; `removed` is null for a
  // set and at most `false` for a delete), so a delivery budget it cannot fit is refused before any decision, audit or write.
  // The exact frame from a real PTY peer (SEC-1: the witness comes first; these cases test the budget after it).
  const raw = async (f: { readonly endpoint: string; readonly env: NodeJS.ProcessEnv }, operation: 'setSecret' | 'deleteSecret', maxResultBytes: number, input: Record<string, unknown>) => {
    unsetRunnerMarkers(); // Q1: the person's own PTY peer (it inherits this process's environment) carries no runner AI/CI marker
    const answer = await terminalRawFrame(f.endpoint, encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: `budget-${maxResultBytes}`, operation,
      delivery: { maxResultBytes }, input: await withGlobalFolder({ schemaVersion: 1, scopeId: 'installation', ...input }, f.env) }, 262144));
    return JSON.parse(answer!.subarray(4).toString('utf8')) as { ok: boolean; result?: unknown; error?: { code: string } };
  };
  const answerBytes = (name: string, action: 'set' | 'delete', removed: boolean | null) => Buffer.byteLength(JSON.stringify({ schemaVersion: 1,
    scopeId: 'installation', name, action, backend: 'core.secret-store.file@1', removed }), 'utf8');

  it('a set whose answer cannot fit the delivery budget is refused before the decision: nothing stored, nothing audited; the exact budget is admitted', async () => {
    const f = await fixture();
    for (const budget of [1, answerBytes('BUDGET_SET', 'set', null) - 1]) {
      expect(await raw(f, 'setSecret', budget, { name: 'BUDGET_SET', value: CANARY })).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } });
    }
    expect(await f.file.get('BUDGET_SET')).toBeUndefined();
    // A delivery refusal is not an authority decision: no `secret-change` record of any effect (the read-only backend precedent).
    expect(changes(f.audit())).toEqual([]);
    const admitted = await raw(f, 'setSecret', answerBytes('BUDGET_SET', 'set', null), { name: 'BUDGET_SET', value: CANARY });
    expect(admitted).toMatchObject({ ok: true, result: { action: 'set', removed: null } });
    expect(await f.file.get('BUDGET_SET')).toBe(CANARY);
    expect(changes(f.audit()).map(subject => subject['action'])).toEqual(['set']);
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);

  it('a delete is admitted on its largest answer (`removed:false`): one byte less is refused even when the secret exists; nothing removed or audited', async () => {
    const f = await fixture();
    await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'BUDGET_DEL', value: CANARY });
    const largest = answerBytes('BUDGET_DEL', 'delete', false);
    expect(answerBytes('BUDGET_DEL', 'delete', true)).toBeLessThan(largest);
    for (const budget of [1, largest - 1]) {
      expect(await raw(f, 'deleteSecret', budget, { name: 'BUDGET_DEL' })).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } });
    }
    expect(await f.file.get('BUDGET_DEL')).toBe(CANARY);
    expect(changes(f.audit()).map(subject => subject['action'])).toEqual(['set']);
    expect(await raw(f, 'deleteSecret', largest, { name: 'BUDGET_DEL' })).toMatchObject({ ok: true, result: { removed: true } });
    expect(await raw(f, 'deleteSecret', largest, { name: 'BUDGET_DEL' })).toMatchObject({ ok: true, result: { removed: false } });
    expect(changes(f.audit()).map(subject => subject['action'])).toEqual(['set', 'delete', 'delete']);
  }, 60_000);

  it('a set that would push the file store past its reader bound is a typed SECRET_STORE_FULL over the socket; every secret stays readable and deletable', async () => {
    const f = await fixture();
    for (let index = 0; index < 15; index++) await f.file.set(`FILL_${String(index).padStart(2, '0')}`, 'x'.repeat(65_536));
    await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'KEEP_ME', value: CANARY });
    const before = await readFile(join(f.globalRoot, 'secrets.json'));
    const refused = await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'OVERFLOW', value: 'x'.repeat(65_536) })
      .then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ code: 'SECRET_STORE_FULL', params: { backend: 'core.secret-store.file@1', maxBytes: '1048576' } });
    expect((await readFile(join(f.globalRoot, 'secrets.json'))).equals(before)).toBe(true);
    expect(await f.file.get('KEEP_ME')).toBe(CANARY);
    // The allowed intent was sealed before the store refused (intent first, as for a held lock): the audit is not the outcome.
    expect(changes(f.audit()).filter(subject => subject['name'] === 'OVERFLOW')).toHaveLength(1);
    expect(await f.client.deleteSecret({ schemaVersion: 1, scopeId: 'installation', name: 'FILL_00' })).toMatchObject({ removed: true });
    expect(await f.client.setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'OVERFLOW', value: 'x'.repeat(65_536) })).toMatchObject({ action: 'set' });
    expect(await f.scanForCanary()).toEqual([]);
  }, 60_000);
});
