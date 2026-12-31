import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { modelPanelSource } from '#surfaces/core/cli-terminal/index.js';
import { inspectDeclaredModels } from '#composition/core/provider-catalog/index.js';
import { familyCandidates, assessFamilyWorker } from '#engine/index.js';
import { createConfiguredConfigApplication } from '#composition/core/config/index.js';
import { renderConfigExplanation } from '#surfaces/core/config/index.js';
import { aiAuthorityFloor, CORE_MODEL_ROLES, WORK_CLASS_WORKER_ROLE, roleModelKey } from '#domain/index.js';
import { connectConfiguredModel } from '#composition/core/model-connect/index.js';
import * as activation from '#composition/core/model-activation/index.js';
import { globalStateRoot, loadConfig } from '#platform/index.js';
import { me, runtime } from '../support/chat-turn-harness.js';
import { fakeAccount, limits } from '../../fixtures/native-headless/account.js';
import { testIsolation } from '../../fixtures/native-headless/connection.js';
import { personMarkersUnset } from '../support/person-env.js';

const scopeId = 'scope', channelId = 'claude-cli-subscription', older = 'claude-sonnet-5-5', newer = 'claude-sonnet-5-6';
const owner = me[0]!, service = { issuer: owner.issuer + '/family-follow', subject: owner.subject };
beforeEach(() => { for (const key of Object.keys(personMarkersUnset())) vi.stubEnv(key, undefined); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('reserves following for the verified service, and gives that service no other action', () => {
  const target = { kind: 'model-activation', id: 'row' }, actor = { ...service, assurance: 'workload-verified' };
  for (const other of [{ ...owner, assurance: 'os-user' }, { issuer: owner.issuer + '/mcp' }, { ...owner, assurance: 'token-verified' }, { ...service, assurance: 'os-user' }])
    expect(aiAuthorityFloor(other, target, 'follow-family')).toBe(true);
  expect(aiAuthorityFloor(actor, target, 'follow-family')).toBe(false);
  expect(aiAuthorityFloor(actor, target, 'activate')).toBe(true);
  expect(aiAuthorityFloor(actor, { ...target, kind: 'run' }, 'follow-family')).toBe(true);
});

async function fixture(channel = channelId, previous = older, next = newer, outside = false) {
  const resource = { kind: 'model-activation', ids: 'all' };
  const f = await runtime({ noServer: true, extraGrants: [
    { id: 'follow', principals: [service], scopes: [scopeId], effect: 'allow', resource, actions: ['follow-family'] },
    { id: 'activation', principals: me, scopes: 'all', effect: 'allow', resource, actions: ['inspect', 'activate', 'deactivate'] },
    ...['config', 'model-invocation'].map(kind => ({ id: kind, principals: me, scopes: 'all', effect: 'allow', resource: { kind, ids: 'all' }, actions: 'all' })),
  ] });
  const options = { env: f.env }, configDir = join(outside ? f.data : globalStateRoot(f.env)!, 'login'), executable = join(f.data, 'bin');
  await mkdir(configDir, { mode: 0o700, recursive: true });
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  vi.spyOn(adapters, 'prepareHeadlessConnection').mockImplementation(async input => {
    await mkdir(input.stateDir, { mode: 0o700, recursive: true });
    return { schemaVersion: 1, executable, configDir, stateDir: input.stateDir, ownerUid: process.getuid!(), minCliVersion: input.minCliVersion };
  });
  const version = vi.spyOn(adapters, 'readHeadlessSealedVersion').mockResolvedValue('9.1.0');
  for (const nativeId of [previous, next]) await connectConfiguredModel(f.project, { schemaVersion: 1, commandId: 'link-' + nativeId,
    scopeId, connection: channel, endpoint: null, model: { nativeId }, cli: { executable, configDir } }, options);
  if (channel !== channelId) await activation.activateConfiguredWorkerModel(f.project, scopeId, { providerId: channel, providerVersion: 1, modelId: previous, modelVersion: 1 }, 'old-worker', options);
  // Simulate a connected profile shipped before this worker was enabled.
  const db = new DatabaseSync(f.ledger);
  try { db.prepare('DELETE FROM model_catalog_activations WHERE model_id=?').run(next); } finally { db.close(); }
  const file = join(f.project, '.deckent/config.json'), original = JSON.parse(await readFile(file, 'utf8'));
  const config = async (edit?: (config: typeof original) => void, enabled = true) => {
    const value = structuredClone(original);
    value.models = { headless: { autoActivateFamilyUpdates: enabled, paidExtraUsage: 'continue' } };
    edit?.(value);
    await writeFile(file, JSON.stringify(value));
  };
  const notice = vi.fn(), controller = new AbortController();
  const run = () => activation.followConfiguredFamilies(f.project, scopeId, options, controller.signal, notice);
  const state = async () => {
    const view = await activation.inspectConfiguredModelCatalog(f.project, { schemaVersion: 1, scopeId, channelId: channel }, { ...options, force: true });
    const row = view.channels[0]!;
    return row.access === 'allowed' && row.models.find(m => m.modelId === next);
  };
  const receipts = () => f.rows("SELECT record FROM model_catalog_receipts WHERE command_id LIKE 'family-follow-%'");
  const panel = async (locale: 'en' | 'tr') => (await modelPanelSource(f.project, scopeId, {
    inspectDeclaredModels, inspectModelCatalog: activation.inspectConfiguredModelCatalog,
  }, { ...options, force: true }, locale).inspect()).notes;
  return { ...f, executable, configDir, options, panel, run, notice, version, controller, config, state, receipts };
}

it.skipIf(process.platform !== 'linux')('follows once in v43, leaves chat alone and respects a later shutdown', async () => {
  const f = await fixture(), chat = () => f.rows('SELECT * FROM model_activations'), before = chat();
  expect((await loadConfig(f.project, f.options)).models.headless.autoActivateFamilyUpdates).toBe(false);
  await f.run(); expect(f.receipts()).toHaveLength(0);
  await f.config(undefined, false); await f.run(); expect(f.receipts()).toHaveLength(0);
  await f.config();
  await activation.startFamilyFollow(f.project, ['missing-scope', scopeId], f.options, 0, f.controller.signal, f.notice);
  await f.run();
  expect(await f.state()).toMatchObject({ activation: { state: 'active', revision: 1 }, familyFollow: 'opened' });
  expect(f.receipts()).toHaveLength(1);
  expect(JSON.parse(String(f.receipts()[0]!.record))).toMatchObject({ actor: service, authorizations: [{ authorization: { ruleId: 'follow' } }] });
  expect(f.rows('SELECT record FROM audit_events').filter(row => JSON.parse(String(row.record)).event.subject.action === 'follow-family')).toHaveLength(1);
  expect(f.notice).toHaveBeenCalledExactlyOnceWith({ scopeId, channelId, modelId: newer, previous: older });
  expect(await f.panel('tr')).toContain(newer + ' işçilere kendiliğinden açıldı.');
  expect(chat()).toEqual(before);
  await activation.applyConfiguredModelCatalog(f.project, { schemaVersion: 1, commandId: 'person-off', action: 'deactivate',
    scopeId, channelId, modelId: newer, expectedRevision: 1 }, f.options);
  await f.run();
  expect(await f.state()).toMatchObject({ activation: { state: 'inactive' } });
  expect(f.receipts()).toHaveLength(1);
});

it.skipIf(process.platform !== 'linux')('honors an explicit installation shutdown and explains it in both languages', async () => {
  const f = await fixture(), path = join(globalStateRoot(f.env)!, 'config.json');
  const original = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
  const install = (enabled: boolean) => writeFile(path, JSON.stringify({ ...original, models: { headless: { autoActivateFamilyUpdates: enabled } } }), { mode: 0o600 });
  const inspect = async () => (await createConfiguredConfigApplication(f.project, { ...f.options, force: true })
    .inspect({ keyPath: 'models.headless.autoActivateFamilyUpdates' })).fields[0]!;
  await f.config();
  await install(false);
  await f.run();
  expect(f.receipts()).toHaveLength(0);
  const field = await inspect();
  expect(field).toMatchObject({ value: false, source: 'global' });
  expect(renderConfigExplanation(field, 'en')).toContain('disabled for this installation');
  expect(renderConfigExplanation(field, 'tr')).toContain('Bu kurulumda');
  await install(true);
  await f.config(undefined, false);
  expect(await inspect()).toMatchObject({ value: false, source: 'project' });
  await f.config(value => { delete value.models; });
  expect(await inspect()).toMatchObject({ value: true, source: 'global' });
});

it.skipIf(process.platform !== 'linux')('stays closed while the installation settings are damaged or hold a malformed choice', async () => {
  const f = await fixture(), path = join(globalStateRoot(f.env)!, 'config.json');
  const original = await readFile(path, 'utf8').catch(() => '{}');
  const choice = (models: unknown) => JSON.stringify({ ...JSON.parse(original), models });
  await f.config();
  for (const text of ['{broken', choice(false), choice({ headless: null }), choice({ headless: { autoActivateFamilyUpdates: 'false' } })]) {
    await writeFile(path, text, { mode: 0o600 });
    await f.run().catch(() => undefined); // The service skips a sweep it cannot read settings for.
    expect(f.receipts(), text).toHaveLength(0);
  }
  await writeFile(path, original, { mode: 0o600 });
  await f.run(); expect(f.receipts()).toHaveLength(1);
});

it.skipIf(process.platform !== 'linux')('requires a current profile, matching login, AI consent, active older generation, measured version and service grant', async () => {
  const f = await fixture();
  for (const change of ['missing', 'consent', 'login', 'scope', 'binding']) {
    await f.config(value => {
      const profiles = value.provider_invocation_profiles.profiles;
      const row = profiles.find((p: { reference: { modelId: string } }) => p.reference.modelId.endsWith('sonnet-5-6'));
      if (change === 'missing') profiles.splice(profiles.indexOf(row), 1);
      if (change === 'consent') row.adapter.definition.delegatedUse = null;
      if (change === 'login') row.adapter.definition.configDir += '-other';
      if (change === 'scope') row.adapter.definition.sourceBinding.scopeId = 'other';
      if (change === 'binding') row.bindingDigest = '0'.repeat(64);
    });
    await f.run(); expect(f.receipts(), change).toHaveLength(0);
  }
  await f.config();
  f.version.mockResolvedValue('0.1.0'); await f.run();
  f.version.mockResolvedValue(null); await f.run();
  f.version.mockResolvedValue('9.1.0');
  await f.writePolicy(f.grants.filter(g => g.id !== 'follow')); await f.run();
  expect(await f.state()).toMatchObject({ familyFollow: 'policy' });
  await f.writePolicy(f.grants);
  f.controller.abort(); await f.run();
  expect(f.receipts()).toHaveLength(0);
});

it.skipIf(process.platform !== 'linux')('rechecks the setting, policy, measured version and a valid role withdrawal after opening the writer', async () => {
  const f = await fixture(), open = adapters.openSqliteModelCatalogStore;
  const path = join(globalStateRoot(f.env)!, 'config.json');
  const original = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
  const role = CORE_MODEL_ROLES.models.find(row => row.channelId === channelId && row.modelId === newer)!;
  const withoutWorker = { ...role, roles: role.roles.filter(value => value !== WORK_CLASS_WORKER_ROLE),
    version: role.version + 1, override: { previousVersion: role.version } };
  const model_roles = { schemaVersion: 1, overlays: [{ schemaVersion: 1, revision: 'withdraw', roles: [], exceptions: [], models: [withoutWorker] }] };
  const writer = vi.spyOn(adapters, 'openSqliteModelCatalogStore');
  for (const change of ['setting', 'policy', 'version', 'role']) {
    await f.config();
    await f.writePolicy(f.grants);
    f.version.mockResolvedValue('9.1.0');
    writer.mockClear().mockImplementationOnce(async (...args) => {
      const store = await open(...args);
      if (change === 'setting') await f.config(undefined, false);
      if (change === 'policy') await f.writePolicy(f.grants.filter(g => g.id !== 'follow'));
      if (change === 'version') f.version.mockResolvedValue('0.1.0');
      if (change === 'role') await writeFile(path, JSON.stringify({ ...original, model_roles }), { mode: 0o600 });
      return store;
    });
    await f.run();
    expect(writer, change).toHaveBeenCalledOnce();
    expect(f.receipts(), change).toHaveLength(0);
  }
  expect(await f.state()).toMatchObject({ activation: null, familyFollow: 'role' });
});

it.skipIf(process.platform !== 'linux')('checks the older activation again after opening the writer', async () => {
  const f = await fixture(); await f.config();
  const open = adapters.openSqliteModelCatalogStore;
  const race = vi.spyOn(adapters, 'openSqliteModelCatalogStore').mockImplementationOnce(async (...args) => {
    const store = await open(...args);
    await activation.applyConfiguredModelCatalog(f.project, { schemaVersion: 1, commandId: 'off-in-race', action: 'deactivate',
      scopeId, channelId, modelId: older, expectedRevision: 1 }, f.options);
    return store;
  });
  await f.run();
  expect(race).toHaveBeenCalled();
  expect(f.receipts()).toHaveLength(0);
  expect(await f.state()).toMatchObject({ activation: null });
});

it.skipIf(process.platform !== 'linux')('keeps Codex waiting without a verified no-credit result', async () => {
  const f = await fixture('codex-cli-subscription', 'gpt-6.2-astra', 'gpt-6.3-astra'); await f.config();
  for (const credits of [null, { hasCredits: true, unlimited: false }, { hasCredits: false, unlimited: true }]) {
    const read = vi.fn(async () => credits);
    await activation.followConfiguredFamilies(f.project, scopeId, f.options, f.controller.signal, f.notice, read);
    expect(read).toHaveBeenCalledOnce();
    expect(f.receipts()).toHaveLength(0);
  }
  const diagnostic = vi.fn();
  await activation.followConfiguredFamilies(f.project, scopeId, f.options, f.controller.signal, f.notice,
    async () => { throw new Error('private failure'); }, diagnostic);
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith({ code: 'QUERY_UNEXPECTED_FAILURE', diagnosticId: expect.any(String), detail: 'follow-family' });
  await f.run();
  expect(await f.state()).toMatchObject({ activation: null, familyFollow: 'credits' });
  expect(await f.panel('en')).toContain('gpt-6.3-astra is waiting because credit status could not be verified.');
  await activation.followConfiguredFamilies(f.project, scopeId, f.options, f.controller.signal, f.notice, async () => ({ hasCredits: false, unlimited: false }));
  expect(f.receipts()).toHaveLength(1);
});

it.skipIf(process.platform !== 'linux')('does not follow a different family after an unwitnessed register', async () => {
  const target = 'claude-opus-5-6', f = await fixture(channelId, older, target);
  await f.config();
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(false);
  const catalog = JSON.parse(await readFile(join(process.cwd(), 'assets/model-catalog/claude-cli-subscription.json'), 'utf8'));
  catalog.revision = 'changed-family';
  const row = catalog.providers[0].models.find((m: { nativeId: string }) => m.nativeId === target);
  row.familyId = 'anthropic.sonnet';
  row.generation = [9, 0];
  await activation.applyConfiguredModelCatalog(f.project, { schemaVersion: 1, scopeId, commandId: 'register', action: 'register', catalog }, f.options);
  await f.run();
  expect(f.receipts()).toHaveLength(0);
  expect(await f.state()).toMatchObject({ activation: null });
});

it.skipIf(process.platform !== 'linux')('requires an active channel, exact family increase, current lifecycle and role in the same scope', async () => {
  const f = await fixture();
  const view = await activation.inspectConfiguredModelCatalog(f.project, { schemaVersion: 1, scopeId, channelId }, f.options);
  const channel = view.channels.find(row => row.access === 'allowed')!;
  const a = channel.models.find(row => row.modelId === older)!, b = channel.models.find(row => row.modelId === newer)!;
  const now = Date.now(), pairs = familyCandidates(channel, now);
  expect(pairs.map(pair => pair.entry.modelId)).toEqual([newer]);
  expect(familyCandidates({ ...channel, activation: null }, now)).toEqual([]);
  expect(familyCandidates({ ...channel, channel: { ...channel.channel, kind: 'http-api' } }, now)).toEqual([]);
  expect(familyCandidates({ ...channel, models: [b] }, now)).toEqual([]);
  for (const row of [
    { ...b, activation: { state: 'inactive' as const, revision: 2 } },
    { ...b, chatState: 'inactive' as const },
    { ...b, modelId: 'unknown', model: { ...b.model, nativeId: 'unknown' } },
    { ...b, model: { ...b.model, lifecycle: { ...b.model.lifecycle, retiredOn: '2020-01-01' } } },
  ]) expect(familyCandidates({ ...channel, models: [a, row] }, now)).toEqual([]);
  const forged = { ...a, model: { ...a.model, familyId: 'other', generation: [9, 9] as const } };
  const lower = { ...b, model: { ...b.model, generation: [1, 0] as const, minCliVersion: '1.0.0' } };
  expect(familyCandidates({ ...channel, models: [forged, lower] }, now)[0]?.minimum).toBe('2.1.354');
  const higher = { ...b, model: { ...b.model, minCliVersion: '9.9.9' } };
  expect(familyCandidates({ ...channel, models: [a, higher] }, now)[0]?.minimum).toBe('9.9.9');
  const strictPrior = { ...a, model: { ...a.model, minCliVersion: '9.9.8' } };
  expect(familyCandidates({ ...channel, models: [strictPrior, b] }, now)[0]?.minimum).toBe('9.9.8');
  const unknown = { ...a, modelId: 'unknown', model: { ...a.model, nativeId: 'unknown' } };
  expect(familyCandidates({ ...channel, models: [unknown, b] }, now)).toEqual([]);
  expect(familyCandidates({ ...channel, channelId: 'other', models: [a, b] }, now)).toEqual([]);
  const roles = new Set([older, newer].map(modelId => roleModelKey({ channelId, modelId })));
  for (const mismatch of ['resourceKey', 'executable']) {
    const plan = await assessFamilyWorker(scopeId, channel, pairs[0]!, { roles, authorize: async () => true, signal: f.controller.signal,
      connection: async row => ({ reference: { providerId: channelId, providerVersion: 1, modelId: row.model.id, modelVersion: 1 },
        resourceKey: 'same-login', executable: '/same-cli', digest: 'a'.repeat(64), version: '9.1.0', checkCredits: false, [mismatch]: row.modelId }) });
    expect(plan, mismatch).toEqual({ status: 'connection' });
  }
  expect(await assessFamilyWorker(scopeId, channel, pairs[0]!, { roles: new Set(), authorize: async () => true,
    connection: async () => null, signal: f.controller.signal })).toEqual({ status: 'role' });
});

it.skipIf(process.platform !== 'linux')('reports a bounded service diagnostic without raw failure data and retries safely', async () => {
  const f = await fixture(), diagnostic = vi.fn().mockRejectedValueOnce(new Error('sink unavailable'));
  await f.config();
  const scan = () => activation.startFamilyFollow(f.project, [scopeId], f.options, 0, f.controller.signal, f.notice, diagnostic);
  vi.spyOn(adapters, 'openSqliteModelCatalogStore').mockRejectedValueOnce(Object.assign(new Error('private-message'.repeat(500)), { code: 'PRIVATE_CODE' }));
  await scan();
  expect(f.receipts()).toHaveLength(0);
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith({ code: 'QUERY_UNEXPECTED_FAILURE', diagnosticId: expect.stringMatching(/^[a-f0-9-]{36}$/u), detail: 'follow-family' });
  await scan();
  expect(f.receipts()).toHaveLength(1);
  expect(diagnostic).toHaveBeenCalledOnce();
});

it.skipIf(process.platform !== 'linux')('retries on the interval without overlap and joins cancellation after one notice', async () => {
  const f = await fixture(); await f.config();
  let busy = false, overlap = false, checks = 0;
  f.version.mockImplementation(async () => {
    overlap ||= busy;
    busy = true;
    await new Promise(resolve => setTimeout(resolve, 5));
    busy = false;
    return ++checks === 1 ? null : '9.1.0';
  });
  const signal = AbortSignal.any([f.controller.signal, AbortSignal.timeout(8000)]);
  await activation.startFamilyFollow(f.project, [scopeId], f.options, 5, signal, event => {
    f.notice(event); f.controller.abort();
  });
  expect(overlap).toBe(false);
  expect(f.notice).toHaveBeenCalledOnce();
  expect(f.receipts()).toHaveLength(1);
});

it.skipIf(process.platform !== 'linux')('never follows a login outside the installation even with a sealed version', async () => {
  const f = await fixture(channelId, older, newer, true);
  await f.config(); await f.run();
  expect(f.receipts()).toHaveLength(0);
  expect(await f.state()).toMatchObject({ activation: null, familyFollow: 'connection' });
});

it.skipIf((await testIsolation()).status !== 'available')('queries the connected account only for an eligible service candidate', async () => {
  const f = await fixture('codex-cli-subscription', 'gpt-6.2-astra', 'gpt-6.3-astra');
  const reader = vi.spyOn(adapters, 'readHeadlessCredits');
  const scan = () => activation.startFamilyFollow(f.project, [scopeId], f.options, 0, f.controller.signal, f.notice);
  await fakeAccount(f.executable, f.configDir, { ...limits(), rateLimitsByLimitId: { other: limits(null).rateLimits } });
  await scan();
  await f.config();
  await f.panel('en');
  f.version.mockResolvedValue(null);
  await scan();
  expect(reader).not.toHaveBeenCalled();
  f.version.mockResolvedValue('9.1.0');
  await scan();
  expect(reader).toHaveBeenCalledOnce();
  expect(await f.state()).toMatchObject({ activation: null, familyFollow: 'credits' });
  expect(f.receipts()).toHaveLength(0);
  await fakeAccount(f.executable, f.configDir, limits());
  await scan();
  await scan();
  expect(await f.state()).toMatchObject({ activation: { state: 'active' }, familyFollow: 'opened' });
  expect(reader).toHaveBeenCalledTimes(2);
  expect(f.receipts()).toHaveLength(1);
  expect(f.notice).toHaveBeenCalledOnce();
}, 15000);
