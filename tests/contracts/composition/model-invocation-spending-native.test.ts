import * as siwc from '#composition/core/siwc/index.js';
import { scopeBudgetCreateCommand } from '#surfaces/core/cli-models/index.js';
import { DatabaseSync } from 'node:sqlite';
import { inspectConfiguredModelReadiness, prepareConfiguredModelSwitch } from '#composition/core/model-connect/index.js';
import { inspectDeclaredModels } from '#composition/core/provider-catalog/index.js';
import { modelPanelSource } from '#surfaces/core/cli-terminal/index.js';
import { startTestRuntimeService, stopTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';
import { createTerminalRuntimeClient } from '../support/terminal-runtime-client.js';
import { createLocalTls } from '../../fixtures/local-tls.js';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, afterEach, expect, it, vi } from 'vitest';
import { invokeConfiguredModel, inspectConfiguredModelInvocation, inspectConfiguredInvocableModels } from '#composition/core/model-invocation/index.js';
import { auditConfiguredProviderSpendAccount, inspectConfiguredProviderSpendAccount } from '#composition/core/provider-spend/index.js';
import { encodeModelBindingDefinition } from '#domain/index.js';
import * as adapters from '#adapters/index.js';
import { openSqliteModelActivationStore, openSqliteModelInvocationReader, openSqliteModelInvocationStore,
  openSqliteProviderSpendIntegrityReader, openSqliteProviderSpendAuditStore, readLocalOsIdentity } from '#adapters/index.js';
import { OAuthConnectionError, ProviderSpendAuditApplication, ModelActivationApplication, ModelBindingApplication, ModelInvocationPurgeApplication, modelInvocationTargetId, verifyProviderSpendIntegrity } from '#engine/index.js';
import * as platform from '#platform/index.js';
import { clearConfigCache, prepareProductFile, resolveProductLayout } from '#platform/index.js';

const roots: string[] = [], servers: Server[] = [];
const sqlite = { busyTimeoutMs: 1000, journalMode: 'delete' as const, durability: 'full' as const };
afterEach(async () => { vi.restoreAllMocks(); await stopTestRuntimeServices(); clearConfigCache(); await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
  server.closeAllConnections(); server.close(() => resolve());
}))); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture(withBudget = true, allow = true, completePricing = true, v5 = false, socketless = false) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-openrouter-composition-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(project, '.deckent'), { recursive: true }), mkdir(data), mkdir(home)]);
  const { key, caPem } = await createLocalTls(root);
  let metadataGets = 0, privacyGets = 0, posts = 0;
  let promptPrice = '0.000001';
  let nativeUsage: Record<string, unknown> | undefined;
  const server = socketless ? null : createServer({ key, cert: caPem }, (request, response) => {
    if (request.url === '/api/v1/endpoints/zdr') { privacyGets++; response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ model_id: 'vendor/model', tag: 'provider/region' }] })); return; }
    if (request.url === '/api/v1/models/vendor/model/endpoints') {
      metadataGets++; response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: { id: 'vendor/model', endpoints: [{
        model_id: 'vendor/model', tag: 'provider/region', provider_name: 'Fixture', context_length: 4096, max_prompt_tokens: 1000,
        max_completion_tokens: 32, status: 0, supports_tool_choice: { auto: true }, supported_parameters: v5 ? ['max_tokens', 'tools', 'tool_choice'] : ['max_completion_tokens'],
        pricing: { prompt: promptPrice, completion: '0.000002', request: completePricing ? '0' : null,
          input_cache_read: '0', input_cache_write: '0', internal_reasoning: '0' },
      }] } })); return;
    }
    if (request.url === '/chat' && request.method === 'POST') {
      posts++; request.resume(); response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({
        id: 'response', object: 'chat.completion', created: 1, model: 'vendor/model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        ...(nativeUsage === undefined ? {} : { usage: nativeUsage }),
      })); return;
    }
    response.writeHead(404); response.end();
  });
  if (server) { servers.push(server); await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); }
  const address = server?.address(); if (server && (!address || typeof address === 'string')) throw new Error('FIXTURE');
  const origin = `https://127.0.0.1:${address && typeof address !== 'string' ? address.port : 4443}`, reference = { providerId: 'openrouter', providerVersion: 1, modelId: 'model', modelVersion: 1 };
  const family = v5 ? 'openai-chat-completions' : 'openrouter-chat-completions';
  const model = { id: 'model', version: 1, nativeId: 'vendor/model', protocols: [{ family, version: 'v1',
    capabilities: v5 ? [{ id: 'tool-calls', version: 1, state: 'supported' }] : [] }] };
  const catalog = { schemaVersion: 1 as const, revision: 'catalog', providers: [{ id: 'openrouter', version: 1, models: [model] }] };
  const definition = { encodingVersion: 1 as const, provider: { id: 'openrouter', version: 1 }, model };
  const binding = { encodingVersion: 1 as const, algorithm: 'sha256' as const,
    digest: createHash('sha256').update(encodeModelBindingDefinition(definition)).digest('hex') };
  const profile = { schemaVersion: 1 as const, id: 'profile', version: 1, scopeId: 'scope', reference, bindingDigest: binding.digest,
    protocol: { family, version: 'v1' }, adapter: { id: v5 ? 'openai-chat-http' : 'openrouter-chat-http', version: v5 ? 5 : 1,
      definition: v5 ? { endpoint: `${origin}/chat`, authentication: { type: 'none' }, tls: { caPem }, maxOutputTokens: 32,
        dialect: { tokenLimitField: 'max_tokens', streamUsage: 'omit', toolChoice: ['auto', 'none', 'required'], finalUsageChoice: 'repeat-finish' },
        tariff: { kind: 'openrouter-endpoint', version: 1, currency: 'USD', metadataEndpoint: `${origin}/api/v1/models/vendor/model/endpoints`,
          endpointTag: 'provider/region', metadataLimits: { maxAgeMs: 60_000, maxResponseBytes: 64_000, timeoutMs: 1000 } } }
      : { endpoint: `${origin}/chat`, authentication: { type: 'none' }, tls: { caPem }, maxOutputTokens: 32,
        metadataEndpoint: `${origin}/api/v1/models/vendor/model/endpoints`, endpointTag: 'provider/region',
        metadataLimits: { maxAgeMs: 60_000, maxResponseBytes: 64_000, timeoutMs: 1000 } } },
    allocation: { id: 'allocation', maxCalls: 3, maxInFlight: 2 }, limits: { requestMaxBytes: 4096, responseMaxBytes: 8192, timeoutMs: 2000 } };
  const config: Record<string, unknown> = { layout: { root: data }, storage: { driver: 'sqlite', sqlite }, provider_catalog: catalog,
    provider_invocation_profiles: { schemaVersion: 1, profiles: [profile] } };
  if (withBudget) config['provider_spending'] = { schemaVersion: 1, budgets: [{ schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 }] };
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify(config), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot: project, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
  const principal = { ...readLocalOsIdentity(), scopeIds: ['scope'] };
  const activation = new ModelActivationApplication({ async verify() { return principal; } }, { async authorize() { return { revision: 'seed', ruleId: 'seed' }; } },
    new ModelBindingApplication({ async read() { return catalog; } }), async () => openSqliteModelActivationStore(ledger, sqlite), () => 1);
  await activation.admit({ schemaVersion: 1, action: 'activate', commandId: 'activate', scopeId: 'scope', reference,
    expectedRevision: 0, catalogRevision: 'catalog', expectedBinding: binding });
  const policyPath = join(data, 'policy.json');
  const policy = (enabled: boolean) => ({ schemaVersion: 1, revision: enabled ? 'allow' : 'deny', restrictions: [], grants: enabled ? [{
    id: 'invoke', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: [{ issuer: principal.issuer, subject: principal.subject }],
    resource: { kind: 'model-invocation', ids: [modelInvocationTargetId(reference)] },
  }] : [] });
  const writePolicy = (enabled: boolean) => writeFile(policyPath, JSON.stringify(policy(enabled)), { mode: 0o600 });
  await writePolicy(allow);
  const command = { schemaVersion: 1 as const, commandId: 'command', scopeId: 'scope', reference, catalogRevision: 'catalog', expectedBinding: binding,
    nativeRequest: { model: 'vendor/model', messages: [{ role: 'user' as const, content: 'private prompt' }], max_completion_tokens: 8 } };
  return { project, ledger, config, profile, configPath: join(project, '.deckent/config.json'), policyPath, policy, writePolicy,
    principal, setUsage(value: Record<string, unknown>) { nativeUsage = value; },
    corruptPrice() { promptPrice = 'private-response-data'; },
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' }, command,
    get metadataGets() { return metadataGets; }, get privacyGets() { return privacyGets; }, get posts() { return posts; } };
}

describe.skipIf(process.platform === 'win32')('requires POSIX local principal; AUTHENTICATION_REQUIRED on Windows UID -1', () => {
it('acquires one native tariff, persists one reservation, and replays without refetch or repost', async () => {
  const f = await fixture(); const first = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(first.receipt.outcome?.state).toBe('responded'); expect([f.metadataGets, f.posts]).toEqual([1, 1]);
  const invocationReader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
  let persisted;
  try { persisted = await invocationReader.loadInspection('scope', first.receipt.claim.invocationId); }
  finally { invocationReader.close(); }
  expect(persisted?.spending).toMatchObject({ schemaVersion: 3, descriptor: { scopeId: 'scope', invocationId: first.receipt.claim.invocationId,
    budgetId: 'budget', budgetRevision: 1, currency: 'USD', quote: { maxChargeMinorUnits: 2,
      pricing: { id: 'openrouter-endpoint-tariff', version: 2, definition: expect.objectContaining({ modelId: 'vendor/model', endpointTag: 'provider/region' }) },
      meter: { id: 'openrouter-text-reservation', version: 2, evidence: expect.objectContaining({ tariffDigest: expect.stringMatching(/^[a-f0-9]{64}$/) }) } } },
    disposition: { state: 'held', reason: 'missing-usage', observedMinorUnits: null, evidenceDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  const spendReader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
  let beforeReplay;
  try { beforeReplay = await verifyProviderSpendIntegrity(spendReader, 'scope', 10); }
  finally { spendReader.close(); }
  expect(beforeReplay).toMatchObject({ reservationCount: 1, reservedMinorUnits: 2, settledMinorUnits: 0,
    checkpoint: { account: { reservedMinorUnits: 2, settledMinorUnits: 0, frozen: false } } });
  expect((await invokeConfiguredModel(f.project, f.command, { env: f.env })).replayed).toBe(true);
  expect([f.metadataGets, f.posts]).toEqual([1, 1]);
  const replayReader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
  try { await expect(verifyProviderSpendIntegrity(replayReader, 'scope', 10)).resolves.toEqual(beforeReplay); }
  finally { replayReader.close(); }
});

async function setupPanel(f: Awaited<ReturnType<typeof fixture>>, locale: platform.Locale = 'en') {
  // Allow the terminal preview's real workspace tool definitions in the local request.
  f.profile.limits.requestMaxBytes = 65_536;
  f.config['terminal'] = { scopeId: 'scope', chat: { schemaVersion: 1, reference: f.command.reference, maxCompletionTokens: 8 } };
  await writeFile(f.configPath, JSON.stringify(f.config)); clearConfigCache();
  return modelPanelSource(f.project, 'scope', { inspectDeclaredModels, inspectInvocableModels: inspectConfiguredInvocableModels,
    inspectModelReadiness: inspectConfiguredModelReadiness, prepareModelSwitch: prepareConfiguredModelSwitch }, { env: f.env }, locale);
}

function panelEffects(f: Awaited<ReturnType<typeof fixture>>) {
  const db = new DatabaseSync(f.ledger, { readOnly: true });
  try {
    return [f.metadataGets, f.privacyGets, f.posts, db.prepare('SELECT COUNT(*) AS n FROM model_invocations').get()?.n,
      db.prepare('SELECT COUNT(*) AS n FROM model_invocation_spend_reservations').get()?.n,
      db.prepare('SELECT COUNT(*) AS n FROM model_activation_receipts').get()?.n];
  } finally { db.close(); }
}

async function checkExpiredSelection(scenario: 'price' | 'timeout' | 'privacy', locale: platform.Locale) {
  const f = await fixture(true, true, true, true), wall = steppedWall(tariffBase, {});
  const panel = await setupPanel(f, locale), read = async () => (await panel.inspect()).choices[0]!;
  const cold = await read();
  expect(cold.fixes?.map(action => action.id)).toEqual(['price']);
  await panel.checkPrice!(cold);
  const ready = await read();
  expect(ready.blocked).toBeNull();
  expect(panelEffects(f)).toEqual([1, 1, 0, 0, 0, 1]);

  // Keep the selectable row on screen past expiry. Only confirmation may fetch again.
  wall.raw += f.profile.adapter.definition.tariff!.metadataLimits.maxAgeMs + 1;
  if (scenario === 'price') f.corruptPrice();
  else vi.mocked(adapters.fetchOpenRouterTariff).mockRejectedValueOnce(new adapters.OpenRouterPricingError(
    scenario === 'timeout' ? 'METADATA_TIMEOUT' : 'PRIVACY_UNAVAILABLE'));
  const failure: unknown = await panel.prepare!(ready).catch(error => error);
  expect(failure).toBeInstanceOf(platform.DeckentError);
  expect(adapters.fetchOpenRouterTariff).toHaveBeenCalledTimes(2);
  expect(panelEffects(f)).toEqual(scenario === 'price' ? [2, 2, 0, 0, 0, 1] : [1, 1, 0, 0, 0, 1]);
  const error = failure as platform.DeckentError;
  const message = platform.ErrorRegistry.get(error.code, locale, error.params)!.message;
  expect([message, JSON.stringify(error.params)].join(' ')).not.toMatch(/private-response-data|127\.0\.0\.1/);
  if (scenario === 'privacy') {
    expect(error.code).toBe('TERMINAL_MODEL_SWITCH_REFUSED');
    expect(message).toContain(locale === 'en' ? 'OpenRouter Privacy settings' : 'OpenRouter Gizlilik ayarlarını');
    return;
  }
  if (scenario === 'timeout') {
    expect(message).toContain(locale === 'en' ? 'Try again later' : 'Daha sonra tekrar deneyin');
    expect(error.code).toBe('PROVIDER_SPEND_TARIFF_UNAVAILABLE');
  } else {
    expect(message).toContain(locale === 'en' ? 'catalog entry openrouter@1/model@1' : 'openrouter@1/model@1 katalog kayd');
    expect(message).toContain('endpointTag');
    expect(error.code).toBe('PROVIDER_SPEND_TARIFF_INVALID');
    expect(error.params).toEqual({ reference: 'openrouter@1/model@1' });
  }
  expect(message).not.toMatch(/\/provider|Verify price|Fiyatı doğrula/);
}

async function checkPanelPrice(scenario: 'panel-ledger' | 'panel-config' | 'panel-tag' | 'panel-price' | 'panel-timeout') {
  const ledgerOnly = scenario === 'panel-ledger';
  const f = await fixture(!ledgerOnly, true, true, true);
  if (scenario === 'panel-tag') f.profile.adapter.definition.tariff!.endpointTag = 'wrong/region';
  if (scenario === 'panel-price') f.corruptPrice();
  const panel = await setupPanel(f), read = async () => (await panel.inspect()).choices[0]!;
  const effects = () => panelEffects(f);
  if (ledgerOnly) {
    expect((await read()).fixes?.map(action => action.id)).toEqual(['budget']);
    const store = adapters.openSqliteProviderSpendManagementStore(f.ledger, sqlite);
    const { id, issuer, subject, assurance } = f.principal;
    try { await store.apply(scopeBudgetCreateCommand('scope', 10, 'terminal'), { id, issuer, subject, assurance },
      { revision: 'seed', ruleId: 'budget' }, Date.now(), 64_000); } finally { store.close(); }
  }
  const cold = await read();
  expect(cold.blocked).toContain('Verify price');
  expect(cold.fixes?.map(action => action.id)).toEqual(['price']);
  expect(effects()).toEqual([0, 0, 0, 0, 0, 1]);
  await f.writePolicy(false);
  await expect(panel.checkPrice!(cold)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(effects()).toEqual([0, 0, 0, 0, 0, 1]);
  await f.writePolicy(true);
  const fetch = vi.spyOn(adapters, 'fetchOpenRouterTariff');
  if (scenario === 'panel-tag' || scenario === 'panel-price' || scenario === 'panel-timeout') {
    const timeout = scenario === 'panel-timeout';
    if (timeout) fetch.mockRejectedValueOnce(new adapters.OpenRouterPricingError('METADATA_TIMEOUT'));
    const failure: unknown = await panel.checkPrice!(cold).catch(error => error);
    expect(failure).toBeInstanceOf(platform.DeckentError);
    expect((await read()).blocked).not.toBeNull();
    expect(effects()).toEqual([timeout ? 0 : 1, timeout ? 0 : 1, 0, 0, 0, 1]);
    const error = failure as platform.DeckentError;
    expect(error.code).toBe(timeout ? 'PROVIDER_SPEND_TARIFF_UNAVAILABLE' : 'PROVIDER_SPEND_TARIFF_INVALID');
    const en = error.localize!('en').message, tr = error.localize!('tr').message;
    expect(en).toContain(timeout ? 'Try again later' : 'catalog entry openrouter@1/model@1');
    expect(tr).toContain(timeout ? 'Daha sonra tekrar deneyin' : 'openrouter@1/model@1 katalog kayd');
    if (!timeout) for (const text of [en, tr]) expect(text).toContain('endpointTag');
    expect([en, tr, JSON.stringify(error.params)].join(' ')).not.toMatch(/private-response-data|127\.0\.0\.1|Verify price|Fiyatı doğrula/);
    return;
  }
  fetch.mockRejectedValueOnce(new adapters.OpenRouterPricingError('PRIVACY_UNAVAILABLE'));
  await expect(panel.checkPrice!(cold)).rejects.toMatchObject({ code: 'OPENROUTER_PRIVACY_UNAVAILABLE' });
  fetch.mockRejectedValueOnce(new adapters.OpenRouterPricingError('METADATA_UNAVAILABLE'));
  await expect(panel.checkPrice!(cold)).rejects.toMatchObject({ code: 'PROVIDER_SPEND_TARIFF_UNAVAILABLE' });
  expect((await read()).fixes?.map(action => action.id)).toEqual(['price']);
  expect(effects()).toEqual([0, 0, 0, 0, 0, 1]);
  await panel.checkPrice!(cold);
  expect((await read()).blocked).toBeNull();
  expect(effects()).toEqual([1, 1, 0, 0, 0, 1]);
  if (!ledgerOnly) {
    delete f.config['provider_spending']; await writeFile(f.configPath, JSON.stringify(f.config)); clearConfigCache();
    expect((await read()).fixes?.map(action => action.id)).toEqual(['budget']);
    await expect(panel.checkPrice!(cold)).rejects.toMatchObject({ code: 'PROVIDER_SPEND_UNAVAILABLE' });
    expect(effects()).toEqual([1, 1, 0, 0, 0, 1]);
    return;
  }
  expect((await invokeConfiguredModel(f.project, f.command, { env: f.env })).receipt.outcome?.state).toBe('responded');
  expect(effects()).toEqual([1, 1, 1, 1, 1, 1]);
}

async function checkWaitingSession() {
  const f = await fixture(false, true, true, true, true);
  const { issuer, subject } = f.principal;
  f.config['provider_invocation_profiles'] = { schemaVersion: 1, profiles: [{ ...f.profile, schemaVersion: 2, billingAxis: 'subscription',
    adapter: { ...adapters.SIWC_INFERENCE.adapter, definition: { schemaVersion: 1, connectionId: '00000000-0000-4000-8000-000000000001',
      owner: { issuer, subject }, rawUse: 'person', delegatedUse: null, apiContinuation: null } } }] };
  // The timing boundary itself is exercised with the real OAuth application in oauth-connection.test.ts.
  const custody = vi.spyOn(siwc, 'withConfiguredSiwcModel').mockRejectedValue(new OAuthConnectionError('OAUTH_CONNECTION_REFRESH_TOO_EARLY'));
  const panel = await setupPanel(f), row = (await panel.inspect()).choices[0]!;
  expect(row.blocked).toContain('Wait a while');
  expect(row.fixes).toEqual([]);
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toMatchObject({ code: 'OAUTH_CONNECTION_REFRESH_TOO_EARLY' });
  expect(custody.mock.calls.map(call => call[4])).toEqual(['inspect', 'inspect']);
  const db = new DatabaseSync(f.ledger, { readOnly: true });
  try { expect(db.prepare('SELECT COUNT(*) AS n FROM model_invocations').get()?.n).toBe(0); } finally { db.close(); }
}

it.each([true, false, 'panel-config', 'panel-ledger', 'panel-tag', 'panel-price', 'panel-timeout', 'waiting-session',
  ...(['en', 'tr'] as const).flatMap(locale => (['price', 'timeout', 'privacy'] as const).map(scenario => ({ locale, scenario }))),
] as const)('v5 configured OpenRouter and subscription first-call gates, budget=%s', async budget => {
  if (typeof budget === 'object') return checkExpiredSelection(budget.scenario, budget.locale);
  if (budget === 'waiting-session') return checkWaitingSession();
  if (typeof budget === 'string') return checkPanelPrice(budget);
  const f = await fixture(budget, true, true, true);
  f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0002 });
  const command = { ...f.command, nativeRequest: { ...f.command.nativeRequest, tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }] } };
  if (!budget) {
    await expect(invokeConfiguredModel(f.project, command, { env: f.env })).rejects.toThrow();
    expect([f.metadataGets, f.posts]).toEqual([0, 0]); return;
  }
  const result = await invokeConfiguredModel(f.project, command, { env: f.env });
  expect(result.receipt.outcome?.state).toBe('responded'); expect([f.metadataGets, f.posts]).toEqual([1, 1]);
  const reader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
  try { expect((await reader.loadInspection('scope', result.receipt.claim.invocationId))?.spending).toMatchObject({
    descriptor: { quote: { meter: { id: 'openrouter-chat-reservation' } } },
    disposition: { state: 'settled-provider-reported', amountMinorUnits: 1 }, measurement: { basis: 'provider-reported', exactMinorUnits: '0.02' },
  }); } finally { reader.close(); }
  expect((await invokeConfiguredModel(f.project, command, { env: f.env })).replayed).toBe(true);
  expect([f.metadataGets, f.posts]).toEqual([1, 1]);
});

it.each([[false, true], [true, false]] as const)('denies missing budget or policy before metadata acquisition', async (budget, policy) => {
  const f = await fixture(budget, policy);
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toThrow();
  expect([f.metadataGets, f.posts]).toEqual([0, 0]);
});

it('rejects incomplete tariff pricing before a claim or native POST', async () => {
  const f = await fixture(true, true, false);
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toThrow();
  expect([f.metadataGets, f.posts]).toEqual([1, 0]);
  const store = await openSqliteModelInvocationStore(f.ledger, sqlite, 'forbid');
  try { await expect(store.loadReceipt('scope', f.command.commandId)).resolves.toBeNull(); }
  finally { store.close(); }
});

async function expectNoAcquisitionEffects(f: Awaited<ReturnType<typeof fixture>>) {
  expect([f.metadataGets, f.posts]).toEqual([0, 0]);
  const reader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
  try { await expect(verifyProviderSpendIntegrity(reader, 'scope', 10)).resolves.toBeNull(); }
  finally { reader.close(); }
}

it('rechecks revoked invoke policy before selected native metadata acquisition', async () => {
  const f = await fixture(), original = adapters.createOpenRouterPricedNative;
  vi.spyOn(adapters, 'createOpenRouterPricedNative').mockImplementation(options => {
    writeFileSync(f.policyPath, JSON.stringify(f.policy(false)), { mode: 0o600 }); clearConfigCache(); return original(options);
  });
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toThrow();
  await expectNoAcquisitionEffects(f);
});

it('rechecks the configured profile before selected native metadata acquisition', async () => {
  const f = await fixture(), original = adapters.createOpenRouterPricedNative;
  vi.spyOn(adapters, 'createOpenRouterPricedNative').mockImplementation(options => {
    writeFileSync(f.configPath, JSON.stringify({ ...f.config,
      provider_invocation_profiles: { schemaVersion: 1, profiles: [] } }), { mode: 0o600 }); clearConfigCache(); return original(options);
  });
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toThrow();
  await expectNoAcquisitionEffects(f);
});

async function inspectAccount(f: Awaited<ReturnType<typeof fixture>>) {
  const reader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
  try { return await verifyProviderSpendIntegrity(reader, 'scope', 10); }
  finally { reader.close(); }
}

it.each(['throws', 'wrong-request', 'malformed-amount'] as const)('keeps a valid response and its reservation when the charge observer %s', async mode => {
  const f = await fixture(), original = adapters.createOpenRouterPricedNative;
  f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0002 });
  vi.spyOn(adapters, 'createOpenRouterPricedNative').mockImplementation(options => {
    const priced = original(options);
    return { ...priced, native: { ...priced.native, observeSpending(prepared, response) {
      if (mode === 'throws') throw new Error('OBSERVER_FAILED');
      const valid = priced.native.observeSpending!(prepared, response);
      if (!valid) throw new Error('FIXTURE_EVIDENCE_MISSING');
      return mode === 'wrong-request' ? { ...valid, requestDigest: 'f'.repeat(64) } : { ...valid, exactMinorUnits: 'invalid' };
    } } };
  });
  const result = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(result.receipt.outcome?.state).toBe('responded');
  const reader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
  try { expect((await reader.loadInspection('scope', result.receipt.claim.invocationId))?.spending).toMatchObject({
    measurement: null, disposition: { state: 'held', reason: 'missing-usage' },
  }); } finally { reader.close(); }
  expect(await inspectAccount(f)).toMatchObject({ reservedMinorUnits: 2, settledExactMinorUnits: '0', settledMinorUnits: 0 });
  expect((await invokeConfiguredModel(f.project, f.command, { env: f.env })).replayed).toBe(true);
  expect([f.metadataGets, f.posts]).toEqual([1, 1]);
});

it('atomically persists exact native charges, aggregates before rounding, and retains only financial evidence across content purge', async () => {
  // Keep the actual acquisition and native clock samples together: STALE_TARIFF also means
  // now < fetchedAtMs after a host clock step. This observes the real clock without replacing it.
  let metadataClock: number[] = [];
  const failures: { stage: string; code: string; clock?: readonly number[]; metadataClock: readonly number[] }[] = [];
  const record = (stage: string, error: unknown, clock?: readonly number[]) => {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
      && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'UNCLASSIFIED';
    failures.push({ stage, code, metadataClock: [...metadataClock], ...(clock ? { clock: [...clock] } : {}) });
  };
  const fetchMetadata = adapters.fetchOpenRouterTariff;
  vi.spyOn(adapters, 'fetchOpenRouterTariff').mockImplementation(async (options, now, signal) => {
    const clock: number[] = []; metadataClock = clock;
    try { return await fetchMetadata(options, () => { const value = now(); clock.push(value); return value; }, signal); }
    catch (error) { record('metadata', error, clock); throw error; }
  });
  const createNative = adapters.createOpenRouterPricedNative;
  vi.spyOn(adapters, 'createOpenRouterPricedNative').mockImplementation(options => {
    const clock: number[] = [];
    const priced = createNative({ ...options, now: () => {
      const value = options.now(); if (clock.length === 16) clock.shift(); clock.push(value); return value;
    } });
    return { ...priced, quote(input) {
      try { return priced.quote(input); } catch (error) { record('quote', error, clock); throw error; }
    }, native: { ...priced.native, async prepare(...args) {
      try { return await priced.native.prepare(...args); } catch (error) { record('prepare', error, clock); throw error; }
    }, async send(...args) {
      try { return await priced.native.send(...args); } catch (error) { record('send', error, clock); throw error; }
    } } };
  });
  const f = await fixture(), policy = f.policy(true);
  policy.grants[0]!.actions.push('inspect', 'inspect-content', 'purge-content');
  await writeFile(f.policyPath, JSON.stringify(policy), { mode: 0o600 });
  f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0002,
    debug_prompt: 'sensitive-usage-payload', cost_details: { upstream_inference_cost: 99 } });
  const invoke = async (command: typeof f.command) => {
    try { return await invokeConfiguredModel(f.project, command, { env: f.env }); }
    catch (error) {
      record('application', error);
      throw new Error(JSON.stringify({ failures }), { cause: error }); // Public composition errors are already redacted.
    }
  };
  const first = await invoke(f.command), second = await invoke({ ...f.command, commandId: 'second' });
  expect(first.receipt.outcome?.state, JSON.stringify({ failures })).toBe('responded');
  expect(second.receipt.outcome?.state, JSON.stringify({ failures })).toBe('responded');
  const query = { schemaVersion: 2 as const, scopeId: 'scope', invocationId: first.receipt.claim.invocationId, reference: f.command.reference };
  const inspected = await inspectConfiguredModelInvocation(f.project, query, { env: f.env });
  expect(inspected).toMatchObject({ schemaVersion: 7, spending: { schemaVersion: 3,
    disposition: { state: 'settled-provider-reported', amountMinorUnits: 1 },
    measurement: { basis: 'provider-reported', exactMinorUnits: '0.02', roundedMinorUnits: 1, currency: 'USD',
      source: { id: 'openrouter-account-charge', field: 'usage.cost', numericSource: '0.0002', minorUnitsPerCurrencyUnit: 100 } } } });
  expect(JSON.stringify(inspected)).not.toContain('sensitive-usage-payload');
  expect(JSON.stringify(inspected.spending)).not.toContain('upstream_inference_cost');
  const account = await inspectAccount(f);
  expect(account).toMatchObject({ reservationCount: 2, reservedMinorUnits: 0, settledMinorUnits: 1,
    checkpoint: { account: { schemaVersion: 3, settledExactMinorUnits: '0.04', settledMinorUnits: 1, frozen: false } } }); // v3: budget periods (alpha.56 BP)
  const accountQuery = { schemaVersion: 1 as const, scopeId: 'scope', budgetId: 'budget', budgetRevision: 1 };
  await expect(inspectConfiguredProviderSpendAccount(f.project, accountQuery, { env: f.env }))
    .rejects.toMatchObject({ code: 'POLICY_DENIED' });
  policy.grants.push({ ...policy.grants[0]!, id: 'account-inspect', actions: ['inspect'],
    resource: { kind: 'provider-spend-account', ids: ['budget'] } });
  await writeFile(f.policyPath, JSON.stringify(policy), { mode: 0o600 });
  const accountView = await inspectConfiguredProviderSpendAccount(f.project, accountQuery, { env: f.env });
  expect(accountView).toMatchObject({ ...accountQuery, schemaVersion: 2, spendingHistoryIntegrity: 'not-recorded', checkpoint: account?.checkpoint });
  expect(JSON.stringify(accountView)).not.toMatch(/private prompt|sensitive-usage-payload|responseContent/);
  await expect(inspectConfiguredProviderSpendAccount(f.project, { ...accountQuery, budgetRevision: 2 }, { env: f.env }))
    .rejects.toMatchObject({ code: 'PROVIDER_SPEND_CONFLICT' });
  expect((await inspectConfiguredModelInvocation(f.project, { ...query, includeResponseContent: true }, { env: f.env })).responseContent)
    .toMatchObject({ response: { usage: { debug_prompt: 'sensitive-usage-payload' } } });
  const purge = new ModelInvocationPurgeApplication({ async verify() { return f.principal; } },
    { async authorize() { return { revision: 'test-purge', ruleId: 'test-purge' }; } },
    async () => openSqliteModelInvocationStore(f.ledger, sqlite, 'forbid'), { now: () => Date.now() });
  await purge.purge({ schemaVersion: 1, commandId: 'purge-first', scopeId: 'scope', invocationId: first.receipt.claim.invocationId,
    reference: f.command.reference, expectedContentDigest: first.receipt.outcome!.content!.digest });
  const after = await inspectConfiguredModelInvocation(f.project, { ...query, includeResponseContent: true }, { env: f.env });
  expect(after).toMatchObject({ contentStatus: 'purged', responseContent: null, spending: inspected.spending });
  expect(JSON.stringify(after)).not.toContain('sensitive-usage-payload');
  expect(await inspectAccount(f)).toEqual(account);
  // alpha.56 BP: the period view carries its own read time; the account itself is unchanged by the purge.
  const reread = await inspectConfiguredProviderSpendAccount(f.project, accountQuery, { env: f.env });
  expect({ ...reread, period: reread.period && { ...reread.period, asOfMs: 0 } }).toEqual({ ...accountView, period: accountView.period && { ...accountView.period, asOfMs: 0 } });
  const replay = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(replay).toMatchObject({ replayed: true, response: null, contentStatus: 'purged' });
  expect([f.metadataGets, f.posts]).toEqual([1, 2]); expect(await inspectAccount(f)).toEqual(account);
});

it('keeps a reported overrun and freezes admission instead of capping or discarding the native amount', async () => {
  const f = await fixture(); f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.02001 });
  const response = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(response.receipt.outcome?.state).toBe('responded');
  const reader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
  try { expect((await reader.loadInspection('scope', response.receipt.claim.invocationId))?.spending).toMatchObject({
    disposition: { state: 'held', reason: 'overrun', observedMinorUnits: 3 },
    measurement: { exactMinorUnits: '2.001', roundedMinorUnits: 3 } }); }
  finally { reader.close(); }
  expect(await inspectAccount(f)).toMatchObject({ reservedMinorUnits: 2, settledMinorUnits: 0,
    checkpoint: { account: { settledExactMinorUnits: '0', frozen: true } } });
  await expect(invokeConfiguredModel(f.project, { ...f.command, commandId: 'after-overrun' }, { env: f.env })).rejects.toThrow();
  expect(f.posts).toBe(1);
});


it('audits native-produced reservations across real pages and reopens one immutable audit receipt', async () => {
  const f = await fixture();
  f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0002 });
  await invokeConfiguredModel(f.project, f.command, { env: f.env });
  await invokeConfiguredModel(f.project, { ...f.command, commandId: 'audit-second' }, { env: f.env });
  const before = await inspectAccount(f); if (!before) throw new Error('ACCOUNT_REQUIRED');
  let authorizations = 0, pages = 0;
  const app = new ProviderSpendAuditApplication({ async verify() { return f.principal; } },
    { async authorize(action, target, principal) {
      expect(action).toBe('audit'); expect(target).toEqual({ scopeId: 'scope', budgetId: 'budget', budgetRevision: 1 });
      expect(principal.id).toBe(f.principal.id); authorizations++;
      return { revision: 'test-audit-policy', ruleId: 'test-account-audit' };
    } }, () => openSqliteProviderSpendAuditStore(f.ledger, sqlite, 'forbid'), async () => {
      const reader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
      return { readPage: async query => { pages++; return reader.readPage(query); }, close: () => reader.close() };
    }, { pageSize: 1, maxReservations: 10, timeoutMs: 1000, maxResultBytes: 64_000 });
  const command = { schemaVersion: 1 as const, commandId: 'audit-native', scopeId: 'scope', budgetId: 'budget',
    budgetRevision: 1, expectedCheckpointDigest: before.checkpoint.digest };
  const result = await app.audit(command);
  expect(result).toMatchObject({ replayed: false, receipt: { command, examinedCheckpoint: {
    reservationCount: 2, account: { settledExactMinorUnits: '0.04', settledMinorUnits: 1, reservedMinorUnits: 0 },
  } } });
  expect([authorizations, pages]).toEqual([2, 2]);
  expect(await app.audit(command)).toEqual({ ...result, replayed: true });
  expect([authorizations, pages]).toEqual([3, 2]);
  const store = await openSqliteProviderSpendAuditStore(f.ledger, sqlite, 'forbid');
  try { expect(await store.find('scope', command.commandId)).toEqual(result.receipt); } finally { store.close(); }
  expect(await inspectAccount(f)).toEqual(before); expect(f.posts).toBe(2);
});

it('uses configured work bounds and distinct live policy to audit native spend, replay and expose staleness', async () => {
  const f = await fixture(), options = { env: f.env };
  f.setUsage({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0002 });
  expect((await invokeConfiguredModel(f.project, f.command, options)).receipt.outcome).toMatchObject({ state: 'responded' });
  const query = { schemaVersion: 1 as const, scopeId: 'scope', budgetId: 'budget', budgetRevision: 1 };
  const writeAccountPolicy = async (audit: boolean) => {
    const policy = f.policy(true);
    policy.grants.push({ ...policy.grants[0]!, id: 'account', actions: audit ? ['inspect', 'audit'] : ['inspect'],
      resource: { kind: 'provider-spend-account', ids: ['budget'] } });
    await writeFile(f.policyPath, JSON.stringify(policy), { mode: 0o600 });
  };
  await writeAccountPolicy(false);
  const before = await inspectConfiguredProviderSpendAccount(f.project, query, options);
  const command = { ...query, commandId: 'configured-audit', expectedCheckpointDigest: before.checkpoint!.digest };
  await expect(auditConfiguredProviderSpendAccount(f.project, command, 64_000, options))
    .rejects.toMatchObject({ code: 'PROVIDER_SPEND_UNAVAILABLE' });
  f.config['provider_spend_audit'] = { schemaVersion: 1, pageSize: 1, maxReservations: 10, timeoutMs: 1000 };
  await writeFile(f.configPath, JSON.stringify(f.config), { mode: 0o600 }); clearConfigCache();
  const bytes = await readFile(f.ledger);
  await expect(auditConfiguredProviderSpendAccount(f.project, command, 64_000, options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  await writeAccountPolicy(true);
  await expect(auditConfiguredProviderSpendAccount(f.project, command, 1, options)).rejects.toMatchObject({ code: 'PROVIDER_SPEND_RESULT_LIMIT' });
  expect(await readFile(f.ledger)).toEqual(bytes);
  const result = await auditConfiguredProviderSpendAccount(f.project, command, 64_000, options);
  expect(result).toMatchObject({ replayed: false, receipt: { actor: { id: f.principal.id }, authorization: { ruleId: 'account' } } });
  expect(await inspectConfiguredProviderSpendAccount(f.project, query, options))
    .toMatchObject({ schemaVersion: 2, audit: result.receipt, spendingHistoryIntegrity: 'consistent' });
  expect(await auditConfiguredProviderSpendAccount(f.project, command, 64_000, options)).toEqual({ ...result, replayed: true });
  expect((await invokeConfiguredModel(f.project, { ...f.command, commandId: 'after-audit' }, options)).receipt.outcome).toMatchObject({ state: 'responded' });
  expect(await inspectConfiguredProviderSpendAccount(f.project, query, options))
    .toMatchObject({ audit: result.receipt, spendingHistoryIntegrity: 'stale' });
  await expect(auditConfiguredProviderSpendAccount(f.project, { ...command, commandId: 'stale-input' }, 64_000, options))
    .rejects.toMatchObject({ code: 'PROVIDER_SPEND_CONFLICT' });
  await writeAccountPolicy(false);
  await expect(auditConfiguredProviderSpendAccount(f.project, command, 64_000, options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(f.posts).toBe(2);
});

/** I40: replace only the platform clock port for this test with the real floored clock over an explicit raw wall source,
 * then move that raw source at exact pricing stages. Date.now is never pinned; composition must read only this port. */
function steppedWall(start: number, steps: { fetch?: readonly number[]; prepare?: number; quote?: number; send?: number }) {
  const wall = { raw: start, samples: [] as number[], errors: [] as string[] };
  const RealClock = platform.SystemTrustedClock, clock = new RealClock(() => { wall.samples.push(wall.raw); return wall.raw; });
  vi.spyOn(platform, 'SystemTrustedClock').mockImplementation(function () { return clock; } as never);
  const fetchSteps = [...(steps.fetch ?? [])], fetchMetadata = adapters.fetchOpenRouterTariff, createNative = adapters.createOpenRouterPricedNative;
  vi.spyOn(adapters, 'fetchOpenRouterTariff').mockImplementation((options, now, signal) =>
    fetchMetadata(options, () => { wall.raw = fetchSteps.shift() ?? wall.raw; return now(); }, signal));
  const at = <T>(value: number | undefined, run: () => T): T => {
    if (value !== undefined) wall.raw = value;
    try { return run(); } catch (error) { wall.errors.push((error as { code?: string }).code ?? 'UNCLASSIFIED'); throw error; }
  };
  vi.spyOn(adapters, 'createOpenRouterPricedNative').mockImplementation(options => {
    const priced = createNative(options);
    return { ...priced, quote: input => at(steps.quote, () => priced.quote(input)), native: { ...priced.native,
      prepare: (...args) => at(steps.prepare, () => priced.native.prepare(...args))
        .catch((error: { code?: string }) => { wall.errors.push(error.code ?? 'UNCLASSIFIED'); throw error; }),
      send: (...args) => at(steps.send, () => priced.native.send(...args))
        .catch((error: { code?: string }) => { wall.errors.push(error.code ?? 'UNCLASSIFIED'); throw error; }) } };
  });
  return wall;
}
const tariffBase = 1_000_000_000;

it('I40: a backward host wall step between acquisition, preparation, quote and send cannot stale a fresh tariff', async () => {
  const f = await fixture(), b = tariffBase;
  const wall = steppedWall(b, { fetch: [b, b - 2_055], prepare: b - 2_100, quote: b - 1_000, send: b - 2_200 });
  const result = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(result.receipt.outcome?.state).toBe('responded'); expect([f.metadataGets, f.posts]).toEqual([1, 1]);
  expect(wall.errors).toEqual([]); expect(wall.samples).toEqual(expect.arrayContaining([b - 2_055, b - 2_100, b - 1_000, b - 2_200]));
  const reader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
  try {
    const persisted = await reader.loadInspection('scope', result.receipt.claim.invocationId);
    // The floored trusted time, not the stepped raw time, reaches the tariff window and the durable quote evidence.
    expect(persisted?.spending?.descriptor.quote).toMatchObject({ pricing: { definition: { selection: { fetchedAtMs: b, expiresAtMs: b + 60_000 } } },
      meter: { evidence: { observedAtMs: b } } });
  } finally { reader.close(); }
});

it('I40: a tariff reached by the advancing floor at its expiry is still rejected before claim and POST', async () => {
  const f = await fixture(), b = tariffBase;
  const wall = steppedWall(b, { fetch: [b, b], prepare: b + 60_000 });
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toMatchObject({ code: 'PROVIDER_SPEND_UNAVAILABLE' });
  expect(wall.errors).toEqual(['STALE_TARIFF']); expect([f.metadataGets, f.posts]).toEqual([1, 0]);
  const store = await openSqliteModelInvocationStore(f.ledger, sqlite, 'forbid');
  try { await expect(store.loadReceipt('scope', f.command.commandId)).resolves.toBeNull(); }
  finally { store.close(); }
});

it('I40: expiry reached at send stays a durable unknown with zero POST, never success', async () => {
  const f = await fixture(), b = tariffBase;
  const wall = steppedWall(b, { fetch: [b, b + 1], send: b + 60_000 });
  const result = await invokeConfiguredModel(f.project, f.command, { env: f.env });
  expect(result.receipt.outcome?.state).toBe('unknown'); expect(wall.errors).toEqual(['STALE_TARIFF']);
  expect((await invokeConfiguredModel(f.project, f.command, { env: f.env })).receipt.outcome?.state).toBe('unknown');
  expect([f.metadataGets, f.posts]).toEqual([1, 0]);
});

});

it.skipIf(process.platform !== 'linux')('governed runtime SDK revisions reach real subsequent invocation admission and reconcile historical holds', async () => {
  const f = await fixture(), initialPolicy = f.policy(true);
  await writeFile(f.policyPath, JSON.stringify({ ...initialPolicy, grants: [...initialPolicy.grants, {
    id: 'spend-management', effect: 'allow', actions: ['inspect', 'reconcile', 'budget-revision'], scopes: ['scope'],
    principals: [{ issuer: f.principal.issuer, subject: f.principal.subject }], resource: { kind: 'provider-spend-account', ids: ['budget'] },
  }] }), { mode: 0o600 });
  const service = await startTestRuntimeService(f.project, f.env);
  try {
    // S-05: the budget revision and the held-spend reconciliation are the person's: a real PTY peer (the service-held terminal witness).
    const client = createTerminalRuntimeClient(f.project, { env: f.env }), first = await client.invokeModel(f.command);
    const current = (await client.inspectProviderSpendAccount({ schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', budgetRevision: 1 })).checkpoint!;
    const revision = await client.manageProviderSpend({ schemaVersion: 1, kind: 'budget-revision', commandId: 'raise', scopeId: 'scope', budgetId: 'budget',
      budgetRevision: 1, expectedCheckpointDigest: current.digest, budget: { ...current.account.budget, revision: 2, limitMinorUnits: 2000 },
      unfreeze: true, evidenceDigest: 'a'.repeat(64) });
    expect(revision.receipt.actor.id).toBe(f.principal.id); expect(revision.receipt.authorization.ruleId).toBe('spend-management');
    const second = await client.invokeModel({ ...f.command, commandId: 'after-revision' });
    const after = (await client.inspectProviderSpendAccount({ schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', budgetRevision: 2 })).checkpoint!;
    expect(after.account.budget).toMatchObject({ revision: 2, limitMinorUnits: 2000 }); expect(after.reservationCount).toBe(2);
    const reader = await openSqliteModelInvocationReader(f.ledger, { busyTimeoutMs: 1000 });
    try { expect((await reader.loadInspection('scope', second.receipt.claim.invocationId))?.spending?.descriptor.budgetRevision).toBe(2); } finally { reader.close(); }
    const result = await client.manageProviderSpend({ schemaVersion: 1, kind: 'reconcile', commandId: 'release-old', scopeId: 'scope', budgetId: 'budget',
      budgetRevision: 2, expectedCheckpointDigest: after.digest, invocationId: first.receipt.claim.invocationId, resolution: 'write-off', exactMinorUnits: '0',
      evidence: { kind: 'write-off', digest: 'b'.repeat(64) } });
    expect(result.receipt.after.reservedMinorUnits).toBeLessThan(after.account.reservedMinorUnits);
  } finally { await stopTestRuntimeService(service); }
});

it.skipIf(process.platform === 'win32').each([false, true])('[unsupported on Windows: managed private ledger files] privacy acquisition refusal crosses configured legacy/v5=%s with no POST or durable hold', async v5 => {
  // Only the external acquisition is replaced: actual composition, policy, activation,
  // engine acquisition error boundary and SQLite reservation store remain in use.
  const f = await fixture(true, true, true, v5, true);
  const document = JSON.parse(await readFile(new URL('../../fixtures/openrouter-endpoints/deepseek--deepseek-v4.1-flash-endpoints.json', import.meta.url), 'utf8')) as
    { data: { id: string; endpoints: Record<string, unknown>[] } };
  const first = document.data.endpoints.find(endpoint => endpoint['tag'] === 'deepseek')!;
  vi.spyOn(adapters, 'fetchOpenRouterTariff').mockImplementationOnce(async options => {
    // Retained endpoint shape/prices; synthetic selected identity and explicit training-only policy.
    document.data.id = options.modelId;
    document.data.endpoints = [{ ...first, model_id: options.modelId, tag: options.endpointTag, data_policy: { training: true, retainsPrompts: true } }];
    adapters.parseOpenRouterTariff(document, { modelId: options.modelId, endpointTag: options.endpointTag, fetchedAtMs: 100, expiresAtMs: 200 }, { data: [] });
    throw new Error('TRAINING_ROUTE_MUST_REFUSE');
  });
  await expect(invokeConfiguredModel(f.project, f.command, { env: f.env })).rejects.toMatchObject({ code: 'OPENROUTER_PRIVACY_UNAVAILABLE' });
  expect(f.posts).toBe(0);
  const reader = await openSqliteProviderSpendIntegrityReader(f.ledger, { busyTimeoutMs: 1000 });
  // No financial account/checkpoint was opened, so integrity returns absence, not a zero balance.
  try { expect(await verifyProviderSpendIntegrity(reader, 'scope', 10)).toBeNull(); }
  finally { reader.close(); }
});
