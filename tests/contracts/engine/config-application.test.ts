import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { ConfigApplication, ConfigApplicationError, configDefinitions, definitionFor, planConfigChange, authorizeConfigWrite } from '../../../src/engine/core/config/index.js';
import { createDefaultConfig, validateConfig, registerConfigSection } from '../../../src/platform/core/config/index.js';
import { ModelBindingApplication } from '#engine/index.js';
import { registerProviderConfig } from '#adapters/index.js';
import { parseModelInvocationProfile } from '#domain/index.js';
import type { ConfigSnapshot, ConfigApprovalPort, ConfigChangeSubject } from '#engine/core/config/index.js';
import { digestText } from '../../../src/platform/core/utils/index.js';
import { DeckentJsonSchemaValidator, type ConfigSectionSchema } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';

const principal = { id: 'test', issuer: 'local-os', subject: 'test', assurance: 'os-user', scopeIds: ['test'] } as const;
const command = { keyPath: 'max_workers', value: 2, principal, scopeId: 'test', commandId: 'config-test' };
function fixture(approvals?: ConfigApprovalPort) {
  const document = {}, effective = createDefaultConfig();
  const snapshot = { document, global: {}, project: {}, effective, digest: null, layer: 'project' as const, env: {} };
  const events: unknown[] = [];
  let published: unknown; let reads = 0;
  const app = new ConfigApplication({
    async snapshot() { reads++; return snapshot; },
    async publish(input, planner) { const plan = await planner(snapshot); published = plan.document; return { keyPath: input.keyPath, layer: 'project', beforeDigest: null, afterDigest: digestText(JSON.stringify(plan.document)), backupPath: null, overridden: false }; },
  }, { ...(approvals ? { approvals } : {}), async authorize() { return 'test-policy'; }, async audit(event) { events.push(event); } });
  return { app, events, reads: () => reads, published: () => published };
}
describe('registry config application', () => {
  it('rejects invalid fields before publish', async () => {
    const f = fixture(); await expect(f.app.set({ ...command, value: -1 })).rejects.toThrow(); expect(f.published()).toBeUndefined(); expect(f.events).toHaveLength(0);
  });
  it('refuses secrets section writes and prototype paths', () => {
    expect(() => planConfigChange({}, 'secrets.backend', 'unsafe', false)).toThrow(ConfigApplicationError);
    expect(() => planConfigChange({}, '__proto__.polluted', true, false)).toThrow(ConfigApplicationError);
  });
  it('set produces one validated document and one value-free audit event', async () => {
    const f = fixture(); await f.app.set(command); expect(f.published()).toMatchObject({ max_workers: 2 }); expect(f.events).toHaveLength(1);
    expect(JSON.stringify(f.events)).not.toContain('"value"'); validateConfig({ ...createDefaultConfig(), ...f.published() as object });
    // setAll: several keys of one document in one publish, one audit event each, from one context; no keys is refused.
    const many = fixture(), { keyPath: _k, value: _v, commandId: _c, ...context } = command; void _k; void _v; void _c;
    await many.app.setAll(context, [{ keyPath: 'max_workers', value: 3, commandId: 'config-a' }, { keyPath: 'language', value: 'tr', commandId: 'config-b' }]);
    expect(many.published()).toMatchObject({ max_workers: 3, language: 'tr' }); expect(many.events).toHaveLength(2);
    expect(many.events.map(event => (event as { subject: { keyPath: string; layer: string } }).subject)).toMatchObject([{ keyPath: 'max_workers', layer: 'project' }, { keyPath: 'language', layer: 'project' }]);
    const empty = fixture(); await expect(empty.app.setAll(context, [] as never)).rejects.toMatchObject({ code: 'CONFIG_KEY_UNKNOWN' }); expect(empty.published()).toBeUndefined();
  });
  it('PROPFIX: a proposal needs an exact approval under allow, again under the write lock; ordinary writes keep allow', async () => {
    let allow = false, deny = false, withdraw = false, admissions = 0;
    const f = fixture({ evaluate: async () => {
      if (deny) throw new ConfigApplicationError('POLICY_DENIED');
      return { decision: 'allow', revision: 'test-policy', ruleId: 'old-ai-allow' };
    }, admit: async () => {
      admissions++;
      return allow && !(withdraw && admissions === 2) ? { approved: { approvalId: 'person-card', actionDigest: 'exact-change', used: async () => false } }
        : { pending: { approvalId: 'person-card', revision: 0, expiresAt: 1000, summary: 'Person decides' } };
    } });
    await expect(f.app.propose(command)).resolves.toMatchObject({ status: 'approval-pending' });
    expect(f.published()).toBeUndefined(); expect(f.events).toEqual([]);
    deny = true;
    await expect(f.app.propose(command)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(f.published()).toBeUndefined(); expect(f.events).toEqual([]);
    deny = false; allow = true; withdraw = true; admissions = 0;
    await expect(f.app.propose(command)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_REQUIRED' });
    expect(f.published()).toBeUndefined(); expect(f.events).toEqual([]);
    withdraw = false;
    await expect(f.app.propose(command)).resolves.toMatchObject({ status: 'applied', approvalId: 'person-card' });
    expect(f.events).toMatchObject([{ subject: { approvalId: 'person-card' } }]);
    const ordinary = fixture({ evaluate: async () => ({ decision: 'allow', revision: 'test-policy', ruleId: 'old-ai-allow' }),
      admit: async () => { throw Error('ordinary allow must not ask'); } });
    await expect(ordinary.app.submit('set', command)).resolves.toMatchObject({ status: 'applied', approvalId: null });
    const unsupported = fixture();
    await expect(unsupported.app.propose(command)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_REQUIRED' });
    expect(unsupported.published()).toBeUndefined(); expect(unsupported.events).toEqual([]);
    // REVISE 4005: the consent-and-bindings pair never opens a registry card. Not allowed before the write: the bindings are not even built and
    // the consent goes alone; allowed first but refused under the layer lock (the publish's own check): the consent goes alone, no card either way.
    registerProviderConfig(); const consent = { ...command, keyPath: 'provider_invocation_profiles', value: { schemaVersion: 1, profiles: [] } };
    const registry = { ...consent, keyPath: 'admission.registry', value: fixtureDockerRegistry(['coding']), commandId: 'config-test.bindings' };
    for (const flip of [false, true]) {
      let built = 0, cards = 0, publishes = 0, published: Record<string, unknown> | undefined; const events: unknown[] = [];
      const snapshot = { document: {}, global: {}, project: {}, effective: createDefaultConfig(), digest: null, layer: 'project' as const, env: {} };
      const pair = new ConfigApplication({ async snapshot() { return snapshot; }, async publish(input, planner) {
        if (++publishes === 1 && flip) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
        const plan = await planner(snapshot); published = plan.document;
        return { keyPath: input.keyPath, layer: 'project', beforeDigest: null, afterDigest: digestText(JSON.stringify(plan.document)), backupPath: null, overridden: false };
      } }, { approvals: { evaluate: async item => ({ decision: item.keyPath === 'admission.registry' && !flip ? 'require-approval' : 'allow', revision: 'test-policy', ruleId: 'r' }),
        admit: async () => { cards++; return { pending: { approvalId: 'card', revision: 0, expiresAt: 1000, summary: 'card' } }; } },
      witness: async () => undefined, async authorize() { return 'test-policy'; }, async audit(event) { events.push(event); } });
      await expect(pair.submitConsentBindings(consent, () => { built++; return registry; })).resolves.toMatchObject({ status: 'applied', approvalId: null });
      expect([built, cards, publishes]).toEqual(flip ? [1, 0, 2] : [0, 0, 1]);
      expect(published).toMatchObject({ provider_invocation_profiles: consent.value }); expect(published).not.toHaveProperty('admission'); expect(events).toHaveLength(1);
    }
    // REVISE 4009: the consent itself needs approval (its card is approved) and the registry flips to require-approval between the batch decision and
    // the per-key one: the registry never reaches a card; the consent goes alone under its own approval.
    let registryReads = 0; const admitted: string[] = [];
    const oldRegistry = fixtureDockerRegistry(['coding']), base = { admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: oldRegistry } };
    const second = { document: base, global: {}, project: base, effective: createDefaultConfig(), digest: null, layer: 'project' as const, env: {} };
    let secondPublished: Record<string, unknown> | undefined;
    const approving = new ConfigApplication({ async snapshot() { return second; }, async publish(input, planner) { const plan = await planner(second); secondPublished = plan.document;
      return { keyPath: input.keyPath, layer: 'project', beforeDigest: null, afterDigest: digestText(JSON.stringify(plan.document)), backupPath: null, overridden: false }; } },
    { approvals: { evaluate: async item => ({ decision: item.keyPath === 'admission.registry' ? ++registryReads >= 3 ? 'require-approval' : 'allow' : 'require-approval', revision: 'test-policy', ruleId: 'r' }),
      admit: async item => { admitted.push(item.keyPath); return { approved: { approvalId: 'consent-card', actionDigest: 'exact', used: async () => false } }; } },
    witness: async () => undefined, async authorize() { return 'test-policy'; }, async audit() { /* counted by publish */ } });
    await expect(approving.submitConsentBindings(consent, () => ({ ...registry, value: fixtureDockerRegistry(['coding', 'review']) }))).resolves.toMatchObject({ status: 'applied', approvalId: 'consent-card' });
    expect(registryReads).toBe(3); expect(admitted.every(keyPath => keyPath === 'provider_invocation_profiles')).toBe(true);
    expect(secondPublished).toMatchObject({ provider_invocation_profiles: consent.value, admission: { registry: oldRegistry } }); // the old registry is kept, only the consent written
  });
  it('denies unauthorized writes before audit and publication', async () => {
    const f = fixture(); const app = new ConfigApplication({ snapshot: async () => { throw Error('should not read'); }, publish: async () => { throw Error('should not publish'); } }, { authorize: async () => { throw new ConfigApplicationError('POLICY_DENIED'); }, audit: async () => { throw Error('should not audit'); } });
    await expect(app.set(command)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(f.published()).toBeUndefined();
  });
  it('shows environment provenance and redacts secret-like fields', async () => {
    const f = fixture(); const view = await f.app.inspect(); expect(view.fields.find(field => field.key === 'max_workers')?.value).toBe('auto');
    const count = f.reads();
    expect(await f.app.explainMany({ keys: ['max_workers', 'language'] })).toMatchObject([{ key: 'max_workers', value: 'auto' }, { key: 'language' }]);
    expect(f.reads() - count).toBe(1);
    await expect(f.app.explain({ keyPath: 'not_a_key' })).rejects.toMatchObject({ code: 'CONFIG_KEY_UNKNOWN' });
    const before = configDefinitions();
    registerConfigSection('cfg_characterization', z.strictObject({ enabled: z.boolean().default(false) }), { metadata: { descriptionKey: 'config.section', tier: 'core', since: '1.0.0-alpha.1', binding: { state: 'bound', consumers: ['src/engine/core/config'] }, apply: 'live' } });
    expect(before.has('cfg_characterization')).toBe(false);
    expect(definitionFor('cfg_characterization.enabled').schema.safeParse(true).success).toBe(true);
    const copy = configDefinitions() as Map<string, unknown>; copy.clear();
    expect(configDefinitions().has('max_workers')).toBe(true);
  });
});

it('preserves foreign section issue order and projected validation across recreated nodes and distinct reference roots', () => {
  const leaf = { $ref: '#/$defs/value' }, issues = [{ message: 'first', path: ['a'] }, { message: 'second', path: ['b'] }];
  for (const [name, type] of [['cfg_projected_text', 'string'], ['cfg_projected_count', 'integer']] as const) {
    const projection = { type: 'object', additionalProperties: false, properties: { value: leaf }, $defs: { value: { type } } };
    const schema: ConfigSectionSchema = { '~standard': { version: 1, vendor: 'leftover-fixture',
      validate: value => value === 'bad' ? { issues } : { value: value ?? {} }, jsonSchema: { input: () => projection, output: () => projection } } };
    registerConfigSection(name, schema, { optional: true, metadata: { descriptionKey: 'config.section', tier: 'custom', since: '1',
      binding: { state: 'bound', consumers: ['src/engine/core/config'] }, apply: 'live' } });
    expect(definitionFor(name).schema.safeParse('bad')).toEqual({ success: false, error: { issues } });
  }
  const spy = vi.spyOn(DeckentJsonSchemaValidator.prototype, 'getValidator');
  try {
    for (let repeat = 0; repeat < 3; repeat++) {
      for (const [name, valid, invalid] of [['cfg_projected_text', 'kept', 4], ['cfg_projected_count', 4, 'kept']] as const) {
        expect(definitionFor(`${name}.value`).schema.safeParse(valid)).toEqual({ success: true, data: valid });
        expect(definitionFor(`${name}.value`).schema.safeParse(invalid)).toEqual({ success: false, error: { issues: [{ message: 'SECTION_INVALID' }] } });
      }
    }
    expect(spy).toHaveBeenCalledTimes(2);
  } finally { spy.mockRestore(); }
});

it('never exposes a secret-like registered nested value', async () => {
  const effective = createDefaultConfig(); effective.layout.resources = { api_token: 'never-print-secret' };
  const app = new ConfigApplication({ snapshot: async () => ({ document: {}, global: {}, project: {}, effective, digest: null, layer: 'project', env: {} }), publish: async () => { throw Error('read only'); } }, { authorize: async () => { throw Error('read only'); }, audit: async () => { throw Error('read only'); } });
  const view = await app.explain({ keyPath: 'layout.resources.api_token' }); expect(view.value).toBe('[REDACTED]'); expect(JSON.stringify(await app.inspect())).not.toContain('never-print-secret');
});


it('preserves resolved secret provenance for leaf and parent inspection', async () => {
  const effective = createDefaultConfig(); effective.layout.resources = { credential: 'RESOLVED_SECRET_CANARY' }; effective['secretPaths'] = ['/layout/resources/credential'];
  const app = new ConfigApplication({ snapshot: async () => ({ document: {}, global: {}, project: {}, effective, digest: null, layer: 'project', env: {} }), publish: async () => { throw Error('read only'); } }, { authorize: async () => { throw Error('read only'); }, audit: async () => { throw Error('read only'); } });
  expect((await app.explain({ keyPath: 'layout.resources.credential' })).value).toBe('[REDACTED]');
  expect(JSON.stringify(await app.explain({ keyPath: 'layout.resources' }))).not.toContain('RESOLVED_SECRET_CANARY');
  expect(JSON.stringify(await app.inspect())).not.toContain('RESOLVED_SECRET_CANARY');
});

it('updates registered array items without holes and refuses noncanonical/out-of-range indexes', () => {
  const a = { id: 'a', kind: 'next-project', path: '/tmp/a', scopeId: 'test' }, b = { ...a, id: 'b' };
  const document = { inspection: { workers: { sources: [a] } } };
  const appended = planConfigChange(document, 'inspection.workers.sources.1', b, false);
  expect(appended).toMatchObject({ inspection: { workers: { sources: [a, b] } } });
  const c = { ...a, id: 'c' };
  expect(planConfigChange(appended, 'inspection.workers.sources.0', c, false)).toMatchObject({ inspection: { workers: { sources: [c, b] } } });
  expect(planConfigChange(appended, 'inspection.workers.sources.0', undefined, true)).toMatchObject({ inspection: { workers: { sources: [b] } } });
  for (const index of ['2', '-1', '01', '9007199254740992']) expect(() => planConfigChange(document, `inspection.workers.sources.${index}`, b, false)).toThrow();
});


it('audit failure applies no configuration effect', async () => {
  const effective = createDefaultConfig(); let published = false;
  const app = new ConfigApplication({ snapshot: async () => { throw Error('unused'); }, publish: async (input, plan) => {
    await plan({ document: {}, global: {}, project: {}, effective, digest: null, layer: 'project', env: {} }); published = true; throw Error('unexpected effect');
  } }, { authorize: async () => 'p1', audit: async () => { throw new ConfigApplicationError('AUDIT_UNAVAILABLE'); } });
  await expect(app.set(command)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' }); expect(published).toBe(false);
});

it('global config writes require installation authority and require-approval remains a typed refusal', () => {
  const policy = { schemaVersion: 1, revision: 'p1', grants: [{ id: 'g1', effect: 'allow', actions: ['write'], scopes: ['test'], principals: [{ issuer: principal.issuer, subject: principal.subject }], resource: { kind: 'config', ids: 'all' } }], restrictions: [] };
  expect(authorizeConfigWrite(policy, principal, command)).toBe('p1');
  expect(() => authorizeConfigWrite(policy, principal, { ...command, layer: 'global' })).toThrow(expect.objectContaining({ code: 'POLICY_DENIED' }));
  expect(() => authorizeConfigWrite({ ...policy, grants: [{ ...policy.grants[0], effect: 'require-approval' }] }, principal, command)).toThrow(expect.objectContaining({ code: 'POLICY_APPROVAL_UNSUPPORTED' }));
});

it('compatibility lookup walks only canonical existing array indexes', async () => {
  const { getConfigValue } = await import('../../../src/platform/core/config/index.js');
  const document = { entries: [{ id: 'Qwen3.8-27B-INT4-W4A16' }] };
  expect(getConfigValue(document, 'entries.0.id')).toBe('Qwen3.8-27B-INT4-W4A16');
  for (const path of ['entries.01.id', 'entries.-1.id', 'entries.1.id', 'entries.length', 'entries.0.__proto__']) expect(() => getConfigValue(document, path)).toThrow();
});

it('numeric token capacity stays visible while credential token keys stay masked', async () => {
  const { configDisplayView, isSensitiveConfigKey } = await import('../../../src/platform/core/config/index.js');
  expect(isSensitiveConfigKey('maxOutputTokens')).toBe(false); expect(isSensitiveConfigKey('contextWindowTokens')).toBe(false);
  for (const key of ['token', 'accessToken', 'auth_token', 'foo_token', 'sessionToken', 'refreshToken', 'apiKey', 'privateKey']) expect(isSensitiveConfigKey(key)).toBe(true);
  const effective = createDefaultConfig();
  const view = configDisplayView({ ...effective, projectRoot: '/tmp/project', productLayout: {}, secretPaths: ['/credentials/arbitrary'],
    capacity: { maxOutputTokens: 32, contextWindowTokens: 64 }, credentials: { arbitrary: 'RESOLVED', accessToken: 'SECRET' } } as never);
  expect(view).toMatchObject({ capacity: { maxOutputTokens: 32, contextWindowTokens: 64 }, credentials: { arbitrary: '[REDACTED]', accessToken: '[REDACTED]' } });
});

it('refuses values that cannot preserve the JSON document contract', () => {
  for (const value of [undefined, NaN, Infinity, BigInt(1)]) expect(() => planConfigChange({}, 'max_workers', value, false)).toThrow();
});

it('refuses cyclic and accessor values as typed JSON failures before evaluating them', () => {
  const cyclic: Record<string, unknown> = {}; cyclic['self'] = cyclic;
  expect(() => planConfigChange({}, 'layout.resources', cyclic, false)).toThrow(expect.objectContaining({ issues: [{ path: 'layout.resources', reason: 'JSON_REQUIRED' }] }));
  let reads = 0; const getter = Object.defineProperty({}, 'credential', { enumerable: true, get() { reads++; return 'PRIVATE'; } });
  expect(() => planConfigChange({}, 'layout.resources', getter, false)).toThrow(); expect(reads).toBe(0);
});

it('worker consent uses the governed config transaction: a witnessed person only; immutable history and read-only provider projection', async () => {
  const record = { operation: 'worker-image.consent@1', id: 'consent', person: { id: principal.id, issuer: principal.issuer, subject: principal.subject },
    scopeId: 'test', providers: ['codex'], sources: ['https://registry.example.invalid:8443/npm/prefix'], proxy: null,
    recipeDigest: 'a'.repeat(64), baseRef: 'node:24', createdAt: '2026-10-26T00:00:00.000Z' };
  const write = { ...command, commandId: 'consent', keyPath: 'toolchains.image.consents', value: [record] };
  const f = fixture();
  await expect(f.app.set(write)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(f.events).toHaveLength(0); expect(f.published()).toBeUndefined();
  const effective = createDefaultConfig(), snapshot = { document: {}, global: {}, project: {}, effective, digest: null, layer: 'project' as const, env: {} };
  const calls: string[] = [];
  const app = new ConfigApplication({ snapshot: async () => snapshot, publish: async (input, plan) => {
    const result = await plan(snapshot); snapshot.document = result.document; snapshot.project = result.document;
    snapshot.effective = validateConfig({ ...createDefaultConfig(), ...result.document }).config;
    return { keyPath: input.keyPath, layer: 'project', beforeDigest: null, afterDigest: digestText(JSON.stringify(result.document)), backupPath: null, overridden: false };
  } }, { authorize: async () => 'policy', audit: async () => { calls.push('audit'); }, witness: async operation => { calls.push(operation); } });
  // Approval/witness is exercised before asserting the requested effect, never substituted with a safe command.
  await expect(app.submit('set', write)).resolves.toMatchObject({ status: 'applied' });
  expect(calls).toContain('workerImage'); expect(calls.filter(call => call === 'audit')).toHaveLength(1);
  expect(await app.explain({ keyPath: 'toolchains.image.providers' })).toMatchObject({ value: ['codex'] });
  await expect(app.set({ ...write, value: [] })).rejects.toMatchObject({ code: 'WORKER_IMAGE_CONSENT_INVALID' });
  await expect(app.set({ ...write, value: [{ ...record, id: 'ai' }], commandId: 'ai', principal: { ...principal, assurance: 'workload-verified' } })).rejects.toThrow();
  await expect(app.set({ ...write, keyPath: 'toolchains.image.providers', value: ['claude'] })).rejects.toMatchObject({ code: 'WORKER_IMAGE_PROVIDERS_READ_ONLY' });
});


it('a masked global catalog write cannot stale another scope profile; identical bindings and profile removal still permit writes', async () => {
  registerProviderConfig();
  const reference = { providerId: 'test-vendor', providerVersion: 1, modelId: 'test-model', modelVersion: 1 };
  const catalog = { schemaVersion: 1, revision: 'before', providers: [{ id: reference.providerId, version: 1,
    models: [{ id: reference.modelId, version: 1, nativeId: 'native', protocols: [{ family: 'test', version: 'v1', capabilities: [] }] }] }] };
  const binding = await new ModelBindingApplication({ read: async () => catalog }).inspect(reference);
  if (binding.status !== 'declared') throw Error('FIXTURE_BINDING');
  const profile = parseModelInvocationProfile({ schemaVersion: 1, id: 'other-scope-profile', version: 1, scopeId: 'other-scope', reference,
    bindingDigest: binding.binding.digest, protocol: { family: 'test', version: 'v1' }, adapter: { id: 'test', version: 1, definition: {} },
    allocation: { id: 'test', maxCalls: null, maxInFlight: 1 }, limits: { requestMaxBytes: 1024, responseMaxBytes: 1024, timeoutMs: 1000 } });
  const global = { provider_catalog: catalog, provider_invocation_profiles: { schemaVersion: 1, profiles: [profile] } };
  const project = { provider_catalog: { ...catalog, revision: 'masking-project' } };
  const snapshot: ConfigSnapshot = { global, project, document: global, layer: 'global', digest: null, env: {},
    effective: validateConfig({ ...createDefaultConfig(), ...global, ...project }).config };
  let writes = 0, audits = 0;
  const app = new ConfigApplication({ snapshot: async () => snapshot, publish: async (input, plan) => {
    const result = await plan(snapshot); writes++;
    return { keyPath: input.keyPath, layer: 'global', beforeDigest: null, afterDigest: digestText(JSON.stringify(result.document)), backupPath: null, overridden: false };
  } }, { authorize: async () => 'policy', audit: async () => { audits++; } });
  const write = { ...command, keyPath: 'provider_catalog.providers.0.models.0.nativeId', value: 'different-native', layer: 'global' as const };
  await expect(app.set(write)).rejects.toMatchObject({ code: 'CONFIG_MODEL_PROFILE_REBIND_REQUIRED', params: { profile: profile.id, scope: profile.scopeId } });
  expect(writes).toBe(0); expect(audits).toBe(0);
  await expect(app.unset({ ...write, keyPath: 'provider_catalog' })).rejects.toMatchObject({ code: 'CONFIG_MODEL_PROFILE_REBIND_REQUIRED' });
  await app.set({ ...write, keyPath: 'provider_catalog.revision', value: 'new-revision-same-binding' });
  expect(writes).toBe(1); expect(audits).toBe(1);
  snapshot.global['provider_invocation_profiles'].profiles = [];
  await app.set(write); expect(writes).toBe(2); expect(audits).toBe(2);

  // Capability reconnect is one publish with two exact-key authorizations; every refusal leaves the snapshot untouched.
  const mine = { ...profile, scopeId: 'test' }, document = { provider_catalog: catalog, provider_invocation_profiles: { schemaVersion: 1, profiles: [mine] } };
  const own: ConfigSnapshot = { ...snapshot, layer: 'project', document, global: {}, project: document,
    effective: validateConfig({ ...createDefaultConfig(), ...document }).config };
  const next = structuredClone(catalog); next.revision = 'capability';
  next.providers[0]!.models[0]!.protocols[0]!.capabilities.push({ id: 'tool-calls', version: 1, state: 'supported' } as never);
  const request = { ...command, keyPath: 'provider_catalog', value: next }, target = { reference, adapter: mine.adapter, protocol: mine.protocol };
  let applied = 0, race = false, deny = false, pending = true, stale = false, rebindUsed = false;
  const subjects = new Map<string, ConfigChangeSubject>(), allowed = new Set<string>(), records: unknown[] = [];
  const approvals: ConfigApprovalPort = {
    async evaluate(input) {
      if (deny && input.keyPath === 'provider_invocation_profiles') throw new ConfigApplicationError('POLICY_DENIED');
      return { decision: pending ? 'require-approval' : 'allow', revision: 'policy', ruleId: 'ask' };
    },
    async admit(input, subject) {
      if (stale) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
      const old = subjects.get(input.keyPath); if (old) expect(subject).toEqual(old); else subjects.set(input.keyPath, subject);
      return allowed.has(input.keyPath) ? { approved: { approvalId: input.keyPath, actionDigest: 'digest', used: async () => rebindUsed && input.keyPath === 'provider_invocation_profiles' } }
        : { pending: { approvalId: input.keyPath, revision: 0, expiresAt: 1000, summary: input.keyPath } };
    },
  };
  const atomic = new ConfigApplication({ snapshot: async () => own, publish: async (input, plan) => {
    const result = await plan(race ? { ...own, digest: 'a'.repeat(64) } : own); applied++;
    expect(result.document).toMatchObject({ provider_catalog: next, provider_invocation_profiles: { profiles: [{ version: 2 }] } });
    expect(result.document['provider_invocation_profiles']).not.toEqual(document.provider_invocation_profiles);
    return { keyPath: input.keyPath, layer: 'project', beforeDigest: null, afterDigest: digestText(JSON.stringify(result.document)), backupPath: null, overridden: false };
  } }, { authorize: async () => 'policy', approvals, audit: async event => { records.push(event); } });
  deny = true;
  await expect(atomic.submitCatalogCapabilities(request, target)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(applied).toBe(0); expect(subjects.size).toBe(0); deny = false;
  await expect(atomic.submitCatalogCapabilities(request, target)).resolves.toMatchObject({ status: 'approval-pending', keyPath: 'provider_catalog' });
  expect(applied).toBe(0); allowed.add('provider_catalog');
  await expect(atomic.submitCatalogCapabilities(request, target)).resolves.toMatchObject({ status: 'approval-pending', keyPath: 'provider_invocation_profiles' });
  expect(applied).toBe(0); expect(records).toEqual([]); allowed.add('provider_invocation_profiles');
  stale = true;
  await expect(atomic.submitCatalogCapabilities(request, target)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_STALE' });
  stale = false; race = true;
  await expect(atomic.submitCatalogCapabilities(request, target)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_STALE' });
  pending = false;
  await expect(atomic.submitCatalogCapabilities(request, target)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(applied).toBe(0); expect(records).toEqual([]); race = false; pending = true;
  // A used second approval must not consume the first one or publish half a change.
  rebindUsed = true;
  await expect(atomic.submitCatalogCapabilities(request, target)).rejects.toMatchObject({ code: 'CONFIG_APPROVAL_USED' });
  expect(applied).toBe(0); expect(records).toEqual([]); rebindUsed = false;
  await expect(atomic.submitCatalogCapabilities(request, target)).resolves.toMatchObject({ status: 'applied' });
  expect(applied).toBe(1); expect(records).toMatchObject([{ subject: { keyPath: 'provider_catalog', approvalId: 'provider_catalog' } },
    { subject: { keyPath: 'provider_invocation_profiles', approvalId: 'provider_invocation_profiles' } }]);
  expect(document.provider_invocation_profiles.profiles).toEqual([mine]);
  const refuse = async (value = next, selected = target) => {
    await expect(atomic.submitCatalogCapabilities({ ...request, value }, selected)).rejects.toMatchObject({ code: 'CONFIG_MODEL_PROFILE_REBIND_REQUIRED' });
    expect(applied).toBe(1); expect(records).toHaveLength(2);
  };
  await refuse(next, { ...target, adapter: { ...mine.adapter, definition: { endpoint: 'https://different.invalid' } } });
  await refuse(next, { ...target, protocol: { family: 'other', version: 'v1' } });
  const identityChange = structuredClone(next); identityChange.providers[0]!.models[0]!.nativeId = 'different'; await refuse(identityChange);
  const protocolChange = structuredClone(next); protocolChange.providers[0]!.models[0]!.protocols[0]!.version = 'v2'; await refuse(protocolChange);
  document.provider_invocation_profiles.profiles = [{ ...mine, bindingDigest: '0'.repeat(64) }]; await refuse();
  document.provider_invocation_profiles.profiles = [profile]; await refuse();
  document.provider_invocation_profiles.profiles = [mine];
  // A masking project catalog cannot be silently rebound through a global write.
  Object.assign(own, { layer: 'global', global: document, project: { provider_catalog: catalog } }); await refuse();
});

it('ERR-M: config permissions accepts branded refusals from either package and refuses a foreign code before any write', async () => {
  const { CodedError, ErrorRegistry } = await import('#platform/index.js');
  const { CodedError: DomainCodedError } = await import('#domain/index.js');
  class EnterpriseCopy extends Error { readonly code = 'POLICY_DENIED'; }
  Object.defineProperty(EnterpriseCopy.prototype, Symbol.for('deckent.coded-error'), { value: true });
  let failure: unknown;
  const app = new ConfigApplication({ snapshot: async () => { throw Error('unexpected read'); }, publish: async () => { throw Error('unexpected write'); } }, {
    authorize: async () => { throw Error('unexpected authorize'); }, audit: async () => { throw Error('unexpected audit'); },
    approvals: { evaluate: async () => { throw failure; }, admit: async () => { throw Error('unexpected approval'); } } });
  const input = { principal, scopeId: 'test', keys: ['max_workers'], layers: ['project'] as const };
  for (failure of [ErrorRegistry.createError('POLICY_DENIED'), new CodedError('POLICY_DENIED'), new DomainCodedError('POLICY_DENIED'), new EnterpriseCopy()])
    await expect(app.permissions(input)).resolves.toEqual([{ keyPath: 'max_workers', layer: 'project', decision: 'deny', ruleId: null }]);
  for (failure of [{ code: 'POLICY_DENIED' }, Object.assign(new Error('POLICY_DENIED'), { code: 'POLICY_DENIED' }), new Error('POLICY_DENIED')])
    await expect(app.permissions(input)).rejects.toBe(failure);
});
