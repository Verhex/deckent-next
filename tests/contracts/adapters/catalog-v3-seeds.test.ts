import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { openSqliteModelCatalogReader, openSqliteModelCatalogStore, readMonitorLedger } from '#adapters/index.js';
import { catalogModelRetired, catalogPinModelEvidence, orderCatalogFamilies, parseModelCatalogCommand, parseProviderCatalogDocument, retiredModelActivationRefusal } from '#domain/index.js';
import { admitWorkerModels, composeModelRolePolicy, inspectAdmissibleWorkerModels, type ModelCatalogAdmission } from '#engine/index.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const options = { busyTimeoutMs: 1000, journalMode: 'wal' as const, durability: 'full' as const };
const seed = async (name: string) => JSON.parse(await readFile(new URL(`../../../assets/model-catalog/${name}.json`, import.meta.url), 'utf8'));
const actor = { id: 'local-os:1000', issuer: 'local-os', subject: '1000', assurance: 'os-user' as const };
function admission(input: unknown): ModelCatalogAdmission {
  const command = parseModelCatalogCommand(input);
  const targets = command.action === 'register' ? command.catalog.providers.map(p => ({ channelId: p.id, modelId: null })) : [{ channelId: command.channelId, modelId: command.modelId }];
  return { command, actor, admittedAtMs: 1, authorizations: targets.map(target => ({ target, action: 'activate', level: command.action === 'register' ? 'installation' : 'scope', authorization: { revision: 'p', ruleId: 'g' } })) };
}
describe('catalog v3 packaged seeds through ledger and admission', () => {
  it('classifies legacy rows only by exact channel and native ID, preserving registered metadata and row identity', async () => {
    for (const file of await readdir(new URL('../../../assets/model-catalog/', import.meta.url))) {
      if (!file.endsWith('.json')) continue;
      for (const { id: channelId, models } of parseProviderCatalogDocument(await seed(file.slice(0, -5))).providers) {
        for (const { familyId, generation, ...model } of models) {
          if (!familyId) continue;
          const legacy = { channelId, model }, other = { channelId: 'other', model };
          const local = { channelId, model: { ...model, familyId: 'local.family', generation } };
          const unknown = { channelId, model: { ...model, nativeId: model.nativeId + '-preview' } };
          const rows = [local, other, unknown, legacy];
          expect(orderCatalogFamilies(rows, familyId)).toEqual([legacy]);
          expect(orderCatalogFamilies(rows, 'local.family')).toEqual([local]);
          expect(model).not.toHaveProperty('familyId');
        }
      }
    }
  });
  it('has exactly the visible Codex selection, source provenance, ultra, retirement and recommendations', async () => {
    const raw = await seed('codex-cli-subscription'); const doc = parseProviderCatalogDocument(raw);
    expect(doc.schemaVersion).toBe(3);
    const existingIds = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'];
    expect(doc.providers[0]!.models.map(m => m.nativeId).sort()).toEqual([...existingIds, 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'].sort());
    expect([...raw.providers[0].models].sort((a, b) => a.priority - b.priority).map(m => m.nativeId)).toEqual([
      'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5',
    ]);
    expect(doc.providers[0]!.models.find(m => m.nativeId === 'gpt-6.3-astra')).toMatchObject({ contextWindow: 272000, minCliVersion: '0.177.3',
      reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low' },
      pricing: { kind: 'subscription' }, provenance: { sourceUrl: 'https://raw.githubusercontent.com/openai/codex/rust-v0.177.3/codex-rs/models-manager/models.json', fetchedOn: '2026-12-12' } });
    expect(raw.providers[0].channel).toMatchObject({ client: 'codex', billing: 'subscription', provenance: { fetchedOn: expect.any(String), etag: expect.any(String), clientVersion: expect.stringMatching(/^0\.\d+\.\d+$/) } });
    expect(raw.providers[0].models.find((m: { nativeId: string }) => m.nativeId === 'gpt-5.5').lifecycle).toMatchObject({ state: 'deprecated', retiredOn: '2026-10-14', replacementModelId: 'gpt-6.1-sol' });
    expect(raw.recommendedActivations[0].modelIds.sort()).toEqual(['gpt-6.3-astra', 'gpt-5.6-terra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol'].sort());
    for (const id of existingIds) expect(raw.providers[0].models.find((m: { nativeId: string }) => m.nativeId === id)).toMatchObject({ canonicalModelId: id, vendorId: 'openai', contextWindow: 272000, maxOutputTokens: null, minClientVersion: '0.159.2', pricing: { kind: 'subscription' } });
    // The CLI debug catalog (first observed 0.169.1, re-read 0.174.0) is observed evidence, not a vendor-declared minimum or session-start name.
    const provenance = { localPath: 'codex debug models', fetchedOn: '2026-12-06T01:32:45Z', clientVersion: '0.174.0' };
    for (const [id, displayName, description, contextWindow, input, priority] of [
      ['gpt-6.2-sol', 'GPT-6.2-Sol', 'Fast, go-to model for coding and everyday work.', 500000, ['text', 'image'], 1],
      ['gpt-6.2-astra', 'GPT-6.2-Astra', 'Our most capable model for complex coding and professional work.', 272000, ['text', 'image'], 2],
    ] as const) expect(doc.providers[0]!.models.find(m => m.nativeId === id)).toEqual({
      id, version: 1, nativeId: id, familyId: priority === 1 ? 'openai.sol' : 'openai.astra', generation: [6, 2], channelModelId: id, canonicalModelId: id, vendorId: 'openai', displayName, description,
      protocols: [{ family: 'codex-jsonl', version: 'v1', capabilities: [] }], aliases: [],
      lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null },
      contextWindow, maxOutputTokens: null, modalities: { input, output: [] },
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'low' },
      capabilities: { tools: 'unknown', vision: 'supported', pdf: 'unknown', structuredOutput: 'unknown', promptCaching: 'unknown', streaming: 'unknown' },
      minCliVersion: '0.169.1', minClientVersion: '0.169.1', visibility: 'list', priority,
      provenance, pricing: { kind: 'subscription', source: provenance, asOf: '2026-12-06' },
    });
  });
  it('keeps Claude recommendations passive at register and includes owner retirement', async () => {
    const raw = await seed('claude-cli-subscription'); expect(raw.schemaVersion).toBe(3);
    // HAIKU55-CATALOG (owner 2026-10-08): Claude Haiku 5.5 joins the recommended active set.
    // FABLE52 (owner 2026-11-09): recommendations move to 5.2; 5.1 remains an exact selectable catalog row.
    expect(raw.recommendedActivations[0].modelIds).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5']);
    const router = parseProviderCatalogDocument(await seed('openrouter-api'));
    for (const family of ['opus', 'sonnet']) {
      const nativeId = `claude-${family}-5-6`, route = `anthropic/claude-${family}-5.6`;
      const bounds = { version: 1, contextWindow: 1_000_000, maxOutputTokens: 128_000, provenance: { fetchedOn: '2026-12-22' } };
      expect(router.providers[0]!.models.find(row => row.nativeId === route)).toMatchObject({ ...bounds, id: route });
      const expected = { ...bounds, lifecycle: { state: 'active', retireNotBefore: '2027-12-21' }, reasoning: { defaultEffort: 'medium' } };
      expect(parseProviderCatalogDocument(raw).providers[0]!.models.find(row => row.nativeId === nativeId))
        .toMatchObject({ ...expected, minCliVersion: '2.1.354', minClientVersion: '2.1.354' });
      expect(parseProviderCatalogDocument(await seed('anthropic-api')).providers[0]!.models.find(row => row.nativeId === nativeId)).toMatchObject(expected);
    }
    expect(raw.providers[0].models.find((m: { nativeId: string }) => m.nativeId === 'claude-haiku-4-5-20251001').lifecycle.retiredOn).toBe('2026-10-15');
    const doc = parseProviderCatalogDocument(raw);
    const haiku = doc.providers[0]!.models.find(m => m.nativeId === 'claude-haiku-4-5-20251001')!;
    expect(haiku.lifecycle.state).toBe('retired');
    expect(haiku.lifecycle.source).toBeNull(); // Owner cutoff, not a vendor retirement announcement.
    expect(catalogModelRetired(haiku.lifecycle, '2026-11-09')).toBe(true);
    const api = parseProviderCatalogDocument(await seed('anthropic-api'));
    for (const catalog of [doc, api]) {
      expect(catalog.providers[0]!.models.find(m => m.nativeId === 'claude-fable-5-1')).toMatchObject({ lifecycle: { state: 'active' } });
      expect(catalog.providers[0]!.models.find(m => m.nativeId === 'claude-fable-5-2')).toMatchObject({
        channelModelId: 'claude-fable-5-2', canonicalModelId: 'claude-fable-5-2', contextWindow: 1_000_000,
        lifecycle: { state: 'active', retireNotBefore: '2027-11-09', source: { observedOn: '2026-11-09' } } });
    }
    expect(doc.providers[0]!.models.find(m => m.nativeId === 'claude-fable-5-2')).toMatchObject({ minCliVersion: '2.1.321', minClientVersion: '2.1.321', pricing: { kind: 'subscription' } });
    expect(api.providers[0]!.models.find(m => m.nativeId === 'claude-fable-5-2')).toMatchObject({ maxOutputTokens: 128_000,
      pricing: { kind: 'per-token', inputPerMTok: '8', outputPerMTok: '40', cacheReadPerMTok: '0.2', cacheWritePerMTok: '10', asOf: '2026-11-09' } });
    const models = api.providers[0]!.models.map(model => ({ modelId: model.nativeId, model }));
    const sonnet = models.find(row => row.modelId === 'claude-sonnet-4-5-20250929')!;
    expect(sonnet.model.lifecycle).toMatchObject({ state: 'deprecated', deprecatedOn: '2026-09-30', retiredOn: '2026-11-30',
      replacementModelId: 'claude-sonnet-5-5', source: { observedOn: '2026-11-09' } });
    expect(catalogModelRetired(sonnet.model.lifecycle, '2026-11-29')).toBe(false);
    expect(retiredModelActivationRefusal(models, sonnet.modelId, '2026-11-29')).toBeNull();
    expect(retiredModelActivationRefusal(models, sonnet.modelId, '2026-11-30')).toMatchObject({ code: 'MODEL_CATALOG_MODEL_RETIRED',
      params: { model: sonnet.modelId, day: '2026-11-30', successor: 'claude-sonnet-5-5' } });
    for (const catalog of [doc, api]) for (const row of catalog.recommendedActivations ?? []) expect(row.modelIds).not.toContain(sonnet.modelId);
    for (const asset of ['model-roles/model-roles', 'native-coding/work-classes']) {
      expect(await readFile(new URL(`../../../assets/${asset}.json`, import.meta.url), 'utf8')).not.toContain(sonnet.modelId);
    }
  });
  it('reads and replays a v2 receipt after registering v3 facts without a ledger migration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'catalog-v2-replay-')); roots.push(root); const path = join(root, 'ledger.db');
    openSqliteLedger(path, options).close(); const store = await openSqliteModelCatalogStore(path, options, 'forbid');
    try {
      const catalog = JSON.parse(await readFile(new URL('../../fixtures/catalog/claude-v2.json', import.meta.url), 'utf8'));
      const old = admission({ schemaVersion: 1, scopeId: 's', commandId: 'old', action: 'register', catalog });
      const receipt = await store.apply(old);
      await store.apply(admission({ schemaVersion: 1, scopeId: 's', commandId: 'new', action: 'register', catalog: await seed('claude-cli-subscription') }));
      expect(await store.apply(old)).toEqual({ ...receipt, replayed: true });
    } finally { store.close(); }
  });
  it('persists metadata, refuses passive/alias/old-client and admits only the exact active scoped pin; monitor exposes provider and billing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'catalog-v3-')); roots.push(root); const path = join(root, 'ledger.db'); openSqliteLedger(path, options).close();
    const store = await openSqliteModelCatalogStore(path, options, 'forbid'); let n = 0;
    const apply = (command: object) => store.apply(admission({ schemaVersion: 1, commandId: `c${++n}`, scopeId: 's', ...command }));
    const channelId = 'codex-cli-subscription', modelId = 'gpt-6.1-sol';
    try {
      const legacy = await seed(channelId);
      for (const model of legacy.providers[0].models) { delete model.familyId; delete model.generation; }
      await apply({ action: 'register', catalog: legacy });
      const reader = await openSqliteModelCatalogReader(path, options);
      try {
        expect(await reader.activation('s', channelId, modelId)).toBeNull();
        expect((await reader.models(channelId)).find(m => m.modelId === modelId)!.model).toMatchObject({ vendorId: 'openai', canonicalModelId: modelId });
        // The frozen pin carries the catalog's client-reported names exactly as admission stamps them (alpha.54 CX; owner K1/K2 rule).
        const rows = (await reader.models(channelId)).map(row => row.model);
        const task = (id = modelId, cliVersion = 'codex-cli 0.159.2') => [{ taskId: 't', profile: { parameters: { nativeSubscription: { schemaVersion: 4, provider: 'codex', preflight: { cliVersion },
          model: { channelId, modelId: id, auxiliaryModelIds: [], ...catalogPinModelEvidence(rows, id) } } } } }];
        await apply({ action: 'activate', channelId, modelId: null, expectedRevision: 0 });
        await expect(admitWorkerModels(task(), 's', reader, Date.parse('2026-10-02'))).rejects.toMatchObject({ code: 'WORKER_MODEL_NOT_ACTIVE' });
        await expect(admitWorkerModels(task('default'), 's', reader, Date.parse('2026-10-02'))).rejects.toMatchObject({ code: 'WORKER_MODEL_ALIAS_REFUSED' });
        await apply({ action: 'activate', channelId, modelId, expectedRevision: 0 });
        const before = await reader.activation('s', channelId, modelId);
        await apply({ action: 'register', catalog: await seed(channelId) });
        expect(await reader.activation('s', channelId, modelId)).toEqual(before);
        expect(await reader.activation('s', channelId, 'gpt-6.3-astra')).toBeNull();
        expect((await reader.models(channelId)).find(m => m.modelId === modelId)).toMatchObject({ revision: 2, model: { familyId: 'openai.sol', generation: [6, 1] } });
        await expect(admitWorkerModels(task(modelId, 'codex-cli 0.159.1'), 's', reader, Date.parse('2026-10-02'))).rejects.toMatchObject({ code: 'WORKER_MODEL_CLI_TOO_OLD' });
        // Admitted with no caveat: admission now resolves to its typed warnings (WORKER-AUTO-REFRESH), none without a refresh in flight.
        await expect(admitWorkerModels(task(), 's', reader, Date.parse('2026-10-02'))).resolves.toEqual([]);
        await expect(admitWorkerModels(task(), 'other', reader, Date.parse('2026-10-02'))).rejects.toMatchObject({ code: 'WORKER_CHANNEL_NOT_ACTIVE' });
        const templates = [{ profile: { id: 'template', version: 1 }, provider: 'codex', cliVersion: 'codex-cli 0.159.2' }];
        const roles = composeModelRolePolicy(undefined), now = Date.parse('2026-10-02'), choices = await inspectAdmissibleWorkerModels(templates, 's', reader, now, { roles, workerRole: 'worker' });
        expect(choices).toEqual([{ profile: templates[0]!.profile, channelId, modelId, auxiliaryModelIds: [],
          availableAuxiliaryModelIds: [modelId], billing: 'subscription', efforts: (await reader.models(channelId)).find(row => row.modelId === modelId)!.model.efforts }]);
        for (const row of await reader.models(channelId)) {
          const admitted = await admitWorkerModels(task(row.modelId), 's', reader, now).then(() => true, () => false);
          expect(choices.some(choice => choice.modelId === row.modelId)).toBe(admitted);
        }
        expect(await inspectAdmissibleWorkerModels(templates, 'other', reader, now, { roles, workerRole: 'worker' })).toEqual([]);
        const oldCli = [{ ...templates[0]!, cliVersion: 'codex-cli 0.159.1' }];
        expect(await inspectAdmissibleWorkerModels(oldCli, 's', reader, now, { roles, workerRole: 'worker' })).toEqual([]);
        expect((await inspectAdmissibleWorkerModels(oldCli, 's', reader, now, { imageRefreshInProgress: true, roles, workerRole: 'worker' })).map(row => row.modelId)).toEqual([modelId]);
      } finally { reader.close(); }
      const map = (await readMonitorLedger(path, { busyTimeoutMs: 1000, maxRuns: 10 })).map;
      // MODEL-STATE-PARITY: the ledger adapter carries catalog metadata only; composition supplies scoped invocation readiness (never guessed here).
      expect(map!.models.find(m => m.modelId === modelId)).toMatchObject({ vendorId: 'openai', billing: 'subscription', active: false });
      expect(map!.models.find(m => m.modelId === 'gpt-5.6-terra')!.active).toBe(false);
    } finally { store.close(); }
  });
});
