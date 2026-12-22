import * as witnessAdapters from '#adapters/index.js';
import { personMarkersUnset } from '../support/person-env.js';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearConfigCache, t } from '#platform/index.js';
import { inspectConfiguredInvocableModels } from '#composition/core/model-invocation/index.js';
import { configuredConfigChoiceSources } from '#composition/core/config/index.js';
import { inspectMonitor } from '#composition/core/monitor/index.js';
import { inspectDeclaredModels } from '#composition/core/provider-catalog/index.js';
import { connectConfiguredModel } from '#composition/core/model-connect/index.js';
import { modelPanelSource, providerPanelPort, type ProviderConnectHost } from '#surfaces/core/cli-terminal/index.js';
import { modelInvocabilityText } from '#engine/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { configPanelTree } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { PROVIDER_CONNECT_REGISTRY, parseProviderConnectRegistry, readProviderConnectSeed } from '#adapters/index.js';
import { hostBound } from '../support/host-bounds.js';
import { runtime, me } from '../support/chat-turn-harness.js';
import { grantFixtureSecrets } from '../../fixtures/project-grant.js';

const providerConnect: ProviderConnectHost = { kinds: [], endpoint: () => ({ ok: false, reason: 'invalid' }), probe: async () => { throw new Error('inspection must never probe'); } };
type Fixture = Awaited<ReturnType<typeof runtime>>;
async function configOf(f: Fixture) { return JSON.parse(await readFile(join(f.project, '.deckent/config.json'), 'utf8')); }
async function writeConfig(f: Fixture, config: unknown) { await writeFile(join(f.project, '.deckent/config.json'), JSON.stringify(config)); clearConfigCache(); }
async function fixture() {
  const f = await runtime({ noServer: true });
  const config = await configOf(f); config.terminal.scopeId = 'scope'; config.service.responseMaxBytes = 1_048_576;
  await writeConfig(f, config); return f;
}
async function parity(f: Fixture, locale: 'en' | 'tr') {
  const options = { env: { ...f.env, DECKENT_LANGUAGE: locale }, heal: false as const };
  const reading = await inspectConfiguredInvocableModels(f.project, 'scope', options);
  const choices = await configuredConfigChoiceSources(f.project, options).list('models', 'terminal.chat.reference');
  const host = { inspectDeclaredModels, inspectInvocableModels: inspectConfiguredInvocableModels, providerConnect };
  const model = await modelPanelSource(f.project, 'scope', host, options, locale).inspect();
  const provider = await providerPanelPort(f.project, 'scope', host, options, locale, () => 'ERROR').inspect();
  const monitor = await inspectMonitor(f.project, options);
  const mapped = monitor.installs[0]!.map!.models;
  const surface = await loadMonitorSurface();
  const rendered = surface.buildMonitorView(monitor, locale, true).tabs.map.flatMap(block => block.kind === 'line' ? block.line : []).map(span => span.text).join('');
  const configTree = configPanelTree({ title: 'Config', notes: [], fields: [{ key: 'terminal.chat.reference', section: 'terminal', description: 'Model', value: '-',
    source: '', apply: '', expected: '', choices, free: false, unsettable: false, sensitive: false,
    locks: { project: { blocked: null, note: null }, global: { blocked: null, note: null } } }] }, terminalPanelLabels(locale).config);
  const configRows = configTree.items[0]!.children![0]!.children!;
  expect(mapped).toHaveLength(reading.models.length);
  for (const entry of reading.models) {
    const reference = entry.reference, state = entry.availability, word = modelInvocabilityText(state, locale);
    const picked = choices.find(choice => JSON.stringify(choice.value) === JSON.stringify(reference))!;
    expect(Boolean(picked.blocked)).toBe(!state.invocable);
    expect(picked.blocked ?? null).toBe(state.invocable ? null : word);
    expect(configRows.find(item => item.id === picked.id)?.blocked?.reason ?? null).toBe(state.invocable ? null : word);
    expect(rendered).toContain(word);
    const row = model.choices.find(choice => JSON.stringify(choice.reference) === JSON.stringify(reference))!;
    // The /model row leads with its own On/Off activation word (U2 one active; this host has no activation reader, so Off), then the shared decision.
    expect(row.blocked).toBe(state.invocable ? null : word);
    expect(row.detail).toBe(`${t('tui.model.state.off', {}, locale)} · ${word} · ${t('terminal.admin.model.toolsSupported', {}, locale)}`);
    expect(provider.invocableModels!.find(item => JSON.stringify(item.reference) === JSON.stringify(reference))!.availability).toEqual(state);
    // FIX9 N2: the note names the connection kind (none registered here, so the provider id) and the model's native id, then the shared decision.
    expect(provider.notes).toContain(`${reference.providerId} / ${entry.nativeId}: ${word}`);
    expect(mapped.find(item => item.channelId === reference.providerId && item.modelId === reference.modelId && item.scopeId === 'scope'))
      .toMatchObject({ reference, active: state.invocable, availability: state });
  }
  expect(f.state.requests).toEqual([]); expect(f.state.tokenize).toEqual([]);
  return reading;
}
async function fileNames(root: string): Promise<string[]> {
  return (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
}

describe('one invocable-now model across monitor, /config, /model and /provider', () => {
  it.skipIf(process.platform === 'win32').each(['active', 'stale-activation', 'not-carried', 'delivery-unfit', 'no-credential', 'local-zero-tariff', 'budget', 'tariff'] as const)('[unsupported on Windows: managed private ledger files] %s: exact same decision on all four surfaces, without model effects or state creation', async scenario => {
      const f = await fixture(), config = await configOf(f), profile = config.provider_invocation_profiles.profiles[0];
      if (scenario === 'stale-activation') config.provider_catalog.revision = 'catalog-2';
      if (scenario === 'not-carried') { const db = new DatabaseSync(f.ledger); try { db.exec('DELETE FROM model_activations'); } finally { db.close(); } }
      if (scenario === 'delivery-unfit') profile.limits.responseMaxBytes = 1_048_576;
      if (scenario === 'no-credential') { profile.adapter.definition.endpoint = 'https://provider.invalid/v1/chat/completions'; profile.adapter.definition.authentication = { type: 'bearer', credentialRef: 'W11_ABSENT_KEY' }; }
      if (scenario === 'local-zero-tariff') config.provider_spending.budgets[0].limitMinorUnits = 0;
      // CORE-BUDGET-HOLD: a verified zero tariff needs no money budget, so the budget refusal is proven on a priced call without one.
      if (scenario === 'budget') { delete config.provider_spending; profile.adapter.definition.tariff = { kind: 'operator-static', version: 2, currency: 'USD',
        inputMinorUnitsPerMillionTokens: 100, outputMinorUnitsPerMillionTokens: 100, cachedInputMinorUnitsPerMillionTokens: 100 }; }
      if (scenario === 'tariff') { profile.adapter.version = 5; profile.adapter.definition.endpoint = 'https://openrouter.ai/api/v1/chat/completions';
        profile.adapter.definition.dialect = { tokenLimitField: 'max_tokens', streamUsage: 'omit', toolChoice: ['auto', 'none', 'required'] };
        profile.adapter.definition.tariff = { kind: 'openrouter-endpoint', version: 1, currency: 'USD', metadataEndpoint: 'https://openrouter.ai/api/v1/models/vendor/model/endpoints',
        endpointTag: 'provider/region', metadataLimits: { maxAgeMs: 60000, maxResponseBytes: 64000, timeoutMs: 1000 } }; }
      await writeConfig(f, config);
      // PRE-8 v2: granted but absent keeps this the missing-key decision (an ungranted key is its own typed refusal, secret-project-vault tests).
      if (scenario === 'no-credential') await grantFixtureSecrets(f.project, 'scope', ['W11_ABSENT_KEY'], { env: f.env });
      const before = { files: await fileNames(f.data), activations: f.rows('SELECT * FROM model_activations'), invocations: f.rows('SELECT * FROM model_invocations'),
        accounts: f.rows('SELECT * FROM provider_spend_accounts'), audit: f.rows('SELECT * FROM audit_events') };
      for (const locale of ['en', 'tr'] as const) {
        const result = await parity(f, locale);
        const state = result.models[0]!.availability;
        if (scenario === 'active' || scenario === 'local-zero-tariff') expect(state).toEqual({ invocable: true, reason: null });
        else expect(state).toMatchObject({ invocable: false, reason: { kind: scenario } });
      }
      expect({ files: await fileNames(f.data), activations: f.rows('SELECT * FROM model_activations'), invocations: f.rows('SELECT * FROM model_invocations'),
        accounts: f.rows('SELECT * FROM provider_spend_accounts'), audit: f.rows('SELECT * FROM audit_events') }).toEqual(before);
    }, 90_000);

  async function connectPriced() {
    const f = await fixture();
    const extra = [
      { id: 'config', effect: 'allow', actions: ['write'], scopes: 'all', principals: me, resource: { kind: 'config', ids: 'all' } },
      { id: 'activation', effect: 'allow', actions: ['activate', 'inspect'], scopes: 'all', principals: me, resource: { kind: 'model-activation', ids: 'all' } },
      { id: 'invoke-all', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: me, resource: { kind: 'model-invocation', ids: 'all' } },
    ];
    await f.writePolicy([...f.grants, ...extra]);
    const env = { ...f.env, DECKENT_OPENAI_KEY: 'W11-only-fake-credential', DECKENT_DEEPSEEK_KEY: 'W11-only-fake-credential',
      DECKENT_GLM_KEY: 'W11-only-fake-credential', DECKENT_ANTHROPIC_KEY: 'W11-only-fake-credential' };
    // PRE-8 v2: the admin lent these main-vault keys to this project.
    await grantFixtureSecrets(f.project, 'scope', ['DECKENT_OPENAI_KEY', 'DECKENT_DEEPSEEK_KEY', 'DECKENT_GLM_KEY', 'DECKENT_ANTHROPIC_KEY'], { env });
    const registry = parseProviderConnectRegistry({ ...PROVIDER_CONNECT_REGISTRY, kinds: [...PROVIDER_CONNECT_REGISTRY.kinds,
      { id: 'w11-api-fixture', labelKey: 'tui.provider.kind.openrouter', available: true, endpoint: { default: null, editable: true },
        key: null, probe: null, connect: { adapter: 'openai-chat-http', chatPath: '/v1/chat/completions', seed: 'openrouter-api',
          dialect: { tokenLimitField: 'max_tokens', streamUsage: 'include', toolChoice: ['auto', 'none', 'required'] } } }] });
    const connected: string[] = [], native: string[] = [];
    // Seven real priced API profiles plus six seeded API references on a keyless, zero-tariff loopback fixture.
    // The fixture verifies the live ledger shape without any metadata/model endpoint or paid call.
    const port = providerPanelPort(f.project, 'scope', { providerConnect: { ...providerConnect, kinds: registry.kinds.map(kind => ({ id: kind.id, labelKey: kind.labelKey, available: kind.available,
        endpointDefault: kind.endpoint.default, endpointEditable: kind.endpoint.editable, keyRequired: kind.key?.required ?? false, secretName: kind.key?.secretName ?? null, probePath: null, endpointChoices: [] })) },
      connectModel: async (root, command, options) => {
        const terminal = vi.spyOn(witnessAdapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
        const markers = Object.keys(personMarkersUnset()).filter(key => process.env[key] !== undefined);
        const values = markers.map(key => process.env[key]!);
        for (const key of markers) delete process.env[key];
        try { return await connectConfiguredModel(root, command, options, { registry }); }
        finally { terminal.mockRestore(); for (const [index, key] of markers.entries()) process.env[key] = values[index]!; }
      } }, { env }, 'en', error => String(error));
    async function connect(connection: string, count: number, seed = connection) {
      const catalog = await readProviderConnectSeed(seed);
      for (const model of catalog.providers.flatMap(provider => provider.models).slice(0, count)) {
        const outcome = await port.connectModel!({ kind: connection, endpoint: connection === 'w11-api-fixture' ? 'http://127.0.0.1:9' : null, model: `seed:${model.nativeId}` });
        expect(outcome.connected, outcome.summary).toBe(true); connected.push(model.id); native.push(model.nativeId);
      }
    }
    await connect('openai-api', 3);
    await connect('deepseek-api', 2);
    await connect('zai-api', 2);
    expect(connected).toHaveLength(7);
    return { f, env, connected, native, connect };
  }

  describe('adding a loopback channel to priced providers', () => {
    // Bound setup and the regression separately, keeping all thirteen sequential writes on one fresh ledger.
    let priced: Awaited<ReturnType<typeof connectPriced>>;
    beforeEach(async () => { priced = await connectPriced(); }, hostBound(30_000));

    it.skipIf(process.platform === 'win32')('[unsupported on Windows: managed private ledger files] regression: 13 API models connected through the /provider producer are invocable in the monitor; connect activates each channel and model (law 6)', async () => {
      const { f, env, connected, native, connect } = priced;
      await connect('w11-api-fixture', 6, 'openrouter-api');
      expect(connected).toHaveLength(13);
      // Law 6 (owner 2026-10-26, Q-L6): connecting a provider activates its channel and each connected model at connect time.
      const activations = f.rows('SELECT channel_id, model_id, state FROM model_catalog_activations') as { channel_id: string; model_id: string; state: string }[];
      expect(activations.every(row => row.state === 'active')).toBe(true);
      expect(activations.filter(row => row.model_id).map(row => row.model_id).sort()).toEqual([...native].sort());
      expect(activations.filter(row => !row.model_id).map(row => row.channel_id).sort()).toEqual(['deepseek-api', 'openai-api', 'openrouter-api', 'zai-api']);
      const snapshot = await inspectMonitor(f.project, { env });
      const shown = snapshot.installs[0]!.map!.models.filter(model => connected.includes(model.modelId));
      expect(shown).toHaveLength(13); for (const model of shown) expect(model.availability, `${model.channelId}/${model.modelId}`).toEqual({ invocable: true, reason: null });
      expect(f.state.requests).toEqual([]); expect(f.rows('SELECT * FROM model_invocations')).toEqual([]);
      expect(JSON.stringify(snapshot)).not.toContain('W11-only-fake-credential');
    }, 90_000);
  });
});
