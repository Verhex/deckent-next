import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { modelPanelSource } from '#surfaces/core/cli-terminal/index.js';
import { inspectDeclaredModels } from '#composition/core/provider-catalog/index.js';
import { familyCandidates, assessFamilyWorker } from '#engine/index.js';
import { aiAuthorityFloor } from '#domain/index.js';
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
  await f.run();
  expect(await f.state()).toMatchObject({ activation: null, familyFollow: 'credits' });
  expect(await f.panel('en')).toContain('gpt-6.3-astra is waiting because credit status could not be verified.');
  await activation.followConfiguredFamilies(f.project, scopeId, f.options, f.controller.signal, f.notice, async () => ({ hasCredits: false, unlimited: false }));
  expect(f.receipts()).toHaveLength(1);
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
    { ...b, model: { ...b.model, familyId: 'other' } },
    { ...b, model: { ...b.model, generation: a.model.generation } },
    { ...b, model: { ...b.model, generation: [4, 9] as const } },
    { ...b, model: { ...b.model, lifecycle: { ...b.model.lifecycle, retiredOn: '2020-01-01' } } },
  ]) expect(familyCandidates({ ...channel, models: [a, row] }, now)).toEqual([]);
  expect(await assessFamilyWorker(scopeId, channel, pairs[0]!, { roles: new Set(), authorize: async () => true,
    connection: async () => null, signal: f.controller.signal })).toEqual({ status: 'role' });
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
