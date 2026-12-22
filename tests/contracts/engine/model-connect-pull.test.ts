import { expect, it, vi } from 'vitest';
import { workerConnectionModelIds, declareConnectedModel, ModelBindingApplication, ModelConnectApplication, type ModelConnectPorts } from '#engine/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { parseProviderCatalogDocument, type AuditEvent, type ModelActivationRecord, type ModelReference } from '#domain/index.js';

it('pull intersects a fresh key list with active priced seed rows, writes each layer once, and preflights AI before any write', async () => {
  const seed = parseProviderCatalogDocument({ schemaVersion: 2, revision: 'seed', providers: [{ id: 'vendor', version: 1,
    channel: { kind: 'http-api', cli: null, aliases: [] }, models: ['a', 'b', 'c'].map(id => ({ id, version: 1, nativeId: id,
      protocols: [{ family: 'test', version: 'v1', capabilities: [] }], lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null },
      minCliVersion: null, efforts: [], aliases: [] })) }] });
  const global: Record<string, unknown> = {}, project: Record<string, unknown> = {}, writes: string[] = [], activations: string[] = [], audits: AuditEvent[] = [];
  let catalogRegistered = false, profileApproved = false;
  const ports: ModelConnectPorts = {
    kind: () => ({ id: 'vendor', available: true, endpoint: { default: 'https://provider.example', editable: false }, keyRequired: false, connect: { seed: 'vendor', chatPath: '/chat', pull: 'available' } }),
    defaults: { requestMaxBytes: 4096, responseMaxBytes: 4096, timeoutMs: 1000, maxInFlight: 1, maxOutputTokens: 100, currency: 'USD', deliveryHeadroomBytes: 512 },
    endpoint: text => text, secretName: () => null, seed: async () => seed, available: async () => ['a', 'c', 'd'], priced: (_kind, id) => id !== 'c',
    adapter: () => ({ adapter: { id: 'test', version: 1, definition: {} }, protocol: { family: 'test', version: 'v1' }, tariff: 'unmetered', billingAxis: 'subscription' }),
    principal: async () => ({ id: 'person', issuer: 'host', subject: 'alice', assurance: 'os-user', scopeIds: ['s'] }),
    layers: async () => ({ global, project, effective: { ...global, ...project } }),
    write: async change => {
      if (change.keyPath === 'provider_invocation_profiles' && !profileApproved) return { approvalId: 'profile-card' };
      writes.push(change.keyPath); project[change.keyPath] = change.value; return null;
    },
    catalogHas: async () => catalogRegistered, register: async () => { catalogRegistered = true; writes.push('register'); },
    binding: async reference => ({ status: 'declared', catalogRevision: 'r', definition: { provider: { id: 'vendor', version: 1 }, model: { id: reference.modelId, version: 1, nativeId: reference.modelId, protocols: [{ family: 'test', version: 'v1', capabilities: [] }] } }, binding: { encodingVersion: 1, algorithm: 'sha256', digest: 'a'.repeat(64) } }),
    activation: async () => null, activate: async input => { activations.push(input.reference.modelId); }, delivers: () => true,
    audit: async event => { audits.push(event); }, policyRevision: async () => 'p', keyStored: async () => null, service: async () => null,
  };
  const command = { schemaVersion: 1, commandId: 'pull', scopeId: 's', connection: 'vendor', model: { pull: 'available' } };
  const app = new ModelConnectApplication(ports), pending = await app.connect(command);
  expect(pending).toMatchObject({ status: 'approval-pending', approval: { approvalId: 'profile-card', keyPath: 'provider_invocation_profiles', layer: 'project' },
    steps: { declaration: 'written', profile: 'present', activation: 'present' } });
  expect(project).not.toHaveProperty('provider_invocation_profiles');
  expect(writes).toEqual(['register', 'provider_catalog']); expect(activations).toEqual([]); expect(audits).toEqual([]);
  profileApproved = true;
  const result = await app.connect(command);
  expect(result.models).toEqual([{ nativeId: 'b', state: 'notOnKey' }, { nativeId: 'c', state: 'unpriced' }, { nativeId: 'd', state: 'notInCatalog' },
    { nativeId: 'a', reference: { providerId: 'vendor', providerVersion: 1, modelId: 'a', modelVersion: 1 }, state: 'connected' }]);
  expect(writes).toEqual(['register', 'provider_catalog', 'provider_invocation_profiles']); expect(activations).toEqual(['a']); expect(audits).toHaveLength(1);
  const off = new ModelConnectApplication({ ...ports, activation: async () => ({ state: 'inactive', revision: 2 } as ModelActivationRecord) });
  await expect(off.connect(command)).rejects.toMatchObject({ code: 'MODEL_CONNECT_NO_AVAILABLE',
    models: expect.arrayContaining([{ nativeId: 'a', state: 'inactive' }]) });
  expect(activations).toEqual(['a']);
  await off.connect({ ...command, commandId: 'explicit', model: { nativeId: 'a' } });
  expect(activations).toEqual(['a', 'a']);
  const saved = structuredClone(project), profile = (project['provider_invocation_profiles'] as { profiles: Record<string, unknown>[] }).profiles[0]!;
  let witnessed = 0;
  const available = vi.fn(ports.available!), discover = vi.fn(async () => seed);
  const unwitnessed = new ModelConnectApplication({ ...ports, available, discover,
    authorizeDelegation: async () => { witnessed++; throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED'); } });
  const consent = (classes: string[]) => ({ delegatedUse: { consentedBy: { issuer: 'host', subject: 'alice' }, atMs: 1, classes } });
  for (const scenario of ['new', 'layer', 'missing-layer', 'pull', 'native', 'unknown-native', 'owner', 'connection', 'scope'] as const) {
    Object.assign(project, structuredClone(saved)); delete global['provider_invocation_profiles'];
    const copy = structuredClone(profile) as { id: string; scopeId: string; adapter: { definition: Record<string, unknown> } };
    copy.adapter.definition = consent(['ai']);
    (project['provider_invocation_profiles'] as { profiles: unknown[] }).profiles = scenario === 'new' ? [] : [copy];
    if (scenario === 'layer') global['provider_invocation_profiles'] = { schemaVersion: 1, profiles: [{ ...copy, adapter: { ...copy.adapter, definition: consent(['ai', 'system']) } }] };
    if (scenario === 'missing-layer') global['provider_invocation_profiles'] = { schemaVersion: 1, profiles: [] };
    if (scenario === 'native') (project['provider_catalog'] as { providers: { models: unknown[] }[] }).providers[0]!.models.push({ id: 'b', version: 1,
      nativeId: 'b', protocols: [{ family: 'test', version: 'v1', capabilities: [] }] });
    if (scenario === 'owner') copy.adapter.definition = { delegatedUse: { consentedBy: { issuer: 'other', subject: 'alice' }, atMs: 1, classes: ['ai', 'system'] } };
    if (scenario === 'connection') copy.id = 'vendor.other.vendor.a.1'; // A connection sharing the prefix cannot authorize this one.
    if (scenario === 'scope') copy.scopeId = 'other';
    available.mockReset(); available.mockImplementation(ports.available!); discover.mockClear();
    const snapshot = JSON.stringify({ global, project, writes, activations, audits });
    if (scenario === 'pull') available.mockResolvedValueOnce(['a', 'b']);
    const guarded = scenario === 'pull' ? new ModelConnectApplication({ ...ports, available, discover, priced: () => true,
      authorizeDelegation: async () => { throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED'); } }) : unwitnessed;
    const model = scenario === 'pull' ? command.model : scenario === 'native' || scenario === 'unknown-native'
      ? { nativeId: 'b' } : { reference: profile['reference'] };
    await expect(guarded.connect({ ...command, model, delegate: scenario === 'layer' ? ['ai', 'system'] : ['ai'] })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(available).not.toHaveBeenCalled(); expect(discover).not.toHaveBeenCalled();
    expect(JSON.stringify({ global, project, writes, activations, audits })).toBe(snapshot);
  }
  expect(witnessed).toBe(8);
  Object.assign(project, structuredClone(saved)); delete global['provider_invocation_profiles'];
  available.mockReset(); available.mockImplementation(ports.available!);
  await expect(app.connect({ ...command, delegate: ['ai'] })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' }); // Missing trusted witness fails closed too.
  // Same-target consent (including narrowing) and explicit none remain unwitnessed; a pull always needs a witness for nonempty delegation.
  const existingConsent = () => {
    (project['provider_invocation_profiles'] as { profiles: { adapter: { definition: Record<string, unknown> } }[] }).profiles[0]!.adapter.definition = consent(['ai', 'system']);
  };
  existingConsent();
  for (const model of [{ reference: profile['reference'] }, { nativeId: 'a' }]) for (const delegate of [['ai', 'system'], ['ai']]) {
    existingConsent();
    expect(await unwitnessed.connect({ ...command, model, delegate })).toMatchObject({ status: 'connected' });
  }
  existingConsent();
  await expect(unwitnessed.connect({ ...command, delegate: ['ai'] })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(await unwitnessed.connect({ ...command, model: { reference: profile['reference'] }, delegate: [] })).toMatchObject({ status: 'connected' });
  expect(await unwitnessed.connect({ ...command, delegate: [] })).toMatchObject({ status: 'connected' });
  const authorizeDelegation = vi.fn(async () => {});
  const person = new ModelConnectApplication({ ...ports, available: async () => ['a', 'b'], priced: () => true, authorizeDelegation });
  expect((await person.connect({ ...command, model: { nativeId: 'b' }, delegate: ['ai'] })).status).toBe('connected');
  expect(authorizeDelegation).toHaveBeenCalled();
  const before = JSON.stringify({ global, project, writes, activations, audits });
  await expect(new ModelConnectApplication({ ...ports, principal: async () => ({ id: 'ai', issuer: 'host/mcp', subject: 'alice', assurance: 'workload-verified', scopeIds: ['s'] }),
    preflight: async () => { throw Object.assign(Error('refused'), { code: 'POLICY_DENIED' }); } }).connect(command)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(JSON.stringify({ global, project, writes, activations, audits })).toBe(before);
  await expect(new ModelConnectApplication({ ...ports, kind: () => ({ ...ports.kind('vendor')!, connect: { ...ports.kind('vendor')!.connect!, pull: 'pick' } }) }).connect(command)).rejects.toMatchObject({ code: 'MODEL_CONNECT_MODEL_UNKNOWN' });
});

it('worker-only connection uses admitted CLI versions, writes no chat config, and activates only the named current models', async () => {
  const seed = parseProviderCatalogDocument({ schemaVersion: 2, revision: 'cli', providers: [{ id: 'workers', version: 1, channel: { kind: 'native-cli', cli: 'codex', aliases: [] },
    models: [{ id: 'a', version: 1, nativeId: 'a', protocols: [{ family: 'worker', version: 'v1', capabilities: [] }], minCliVersion: '0.159.2', efforts: [], aliases: [],
      lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null } }] }] });
  const source = (cliVersion: string) => ({ admission: { registry: { profiles: [{ id: 'worker', version: 1, parameters: { nativeSubscription: { provider: 'codex', preflight: { cliVersion } } } }] } } });
  expect(workerConnectionModelIds(seed, source('codex-cli 0.159.1'))).toEqual([]);
  expect(workerConnectionModelIds(seed, source('codex-cli 0.159.2'))).toEqual(['a']);
  const writes: string[] = [];
  const ports = { kind: () => ({ id: 'workers', available: true, endpoint: { default: null, editable: false }, keyRequired: false, connect: { seed: 'workers', chatPath: null, catalogOnly: true, pull: 'available' } }),
    defaults: {}, endpoint: () => null, secretName: () => null, seed: async () => seed, available: async () => ['a'], priced: () => true,
    principal: async () => ({ id: 'person', issuer: 'host', subject: 'alice', assurance: 'os-user', scopeIds: ['s'] }), layers: async () => ({ global: {}, project: {}, effective: {} }),
    catalogHas: async () => false, register: async () => { writes.push('catalog'); }, workerActivate: async () => { writes.push('worker'); return true; },
    write: async () => { throw Error('chat config must stay untouched'); }, adapter: async () => { throw Error('worker connection has no chat adapter'); },
    binding: async () => { throw Error('worker connection has no chat binding'); }, audit: async () => {}, policyRevision: async () => 'p', keyStored: async () => null, service: async () => null } as unknown as ModelConnectPorts;
  const result = await new ModelConnectApplication(ports).connect({ schemaVersion: 1, commandId: 'worker', scopeId: 's', connection: 'workers', model: { pull: 'available' } });
  expect(result).toMatchObject({ status: 'connected', steps: { declaration: 'skipped', profile: 'skipped', activation: 'written' } });
  expect(writes).toEqual(['catalog', 'worker']);
});

it('BeUser AYSE-16: a reconnect that only adds a proven capability updates the declaration; any other difference stays a conflict', async () => {
  const model = (capabilities: unknown[], nativeId = 'n') => ({ id: 'm', version: 1, nativeId, protocols: [{ family: 'openai-chat-completions', version: 'v1', capabilities }] });
  const declare = (m: ReturnType<typeof model>) => ({ provider: { id: 'p', version: 1 }, model: m }) as never;
  const tool = { id: 'tool-calls', version: 1, state: 'supported' };
  const current = declareConnectedModel(null, declare(model([])))!;
  const upgraded = declareConnectedModel(current, declare(model([tool])))!;
  expect(upgraded.providers[0]!.models).toHaveLength(1); expect(upgraded.providers[0]!.models[0]!.protocols[0]!.capabilities).toEqual([tool]);
  expect(declareConnectedModel(upgraded, declare(model([tool])))).toBeNull();
  const unsupported = declareConnectedModel(null, declare(model([{ ...tool, state: 'unsupported' }])))!;
  expect(declareConnectedModel(unsupported, declare(model([tool])))?.providers[0]!.models[0]!.protocols[0]!.capabilities).toEqual([tool]);
  expect(() => declareConnectedModel(upgraded, declare(model([])))).toThrow(expect.objectContaining({ code: 'MODEL_CONNECT_DECLARATION_CONFLICT' }));
  expect(() => declareConnectedModel(current, declare(model([], 'other')))).toThrow(expect.objectContaining({ code: 'MODEL_CONNECT_DECLARATION_CONFLICT' }));
});

it('BeUser M-01: a headless CLI pull connects the models with an admitted CLI version and lists the others, never refusing the whole pull', async () => {
  const model = (id: string, minCliVersion: string | null) => ({ id, version: 1, nativeId: id, protocols: [{ family: 'stream', version: 'v1', capabilities: [] }], minCliVersion, efforts: [], aliases: [],
    lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null } });
  const seed = parseProviderCatalogDocument({ schemaVersion: 2, revision: 'cli', providers: [{ id: 'brain', version: 1, channel: { kind: 'native-cli', cli: 'claude', aliases: [] },
    models: [model('new', '2.1.0'), model('old', null)] }] });
  const adapted: string[] = [], project: Record<string, unknown> = {};
  const ports = { kind: () => ({ id: 'brain', available: true, endpoint: { default: null, editable: false }, keyRequired: false, connect: { seed: 'brain', chatPath: null, pull: 'available' } }),
    defaults: { requestMaxBytes: 4096, responseMaxBytes: 4096, timeoutMs: 1000, maxInFlight: 1, maxOutputTokens: 100, currency: 'USD', deliveryHeadroomBytes: 512 },
    endpoint: () => null, secretName: () => null, seed: async () => seed, priced: () => true,
    adapter: async (_kind: string, value: { nativeId: string }) => { adapted.push(value.nativeId); return { adapter: { id: 'cli', version: 1, definition: {} }, protocol: { family: 'stream', version: 'v1' }, tariff: 'unmetered' }; },
    principal: async () => ({ id: 'person', issuer: 'host', subject: 'alice', assurance: 'os-user', scopeIds: ['s'] }), layers: async () => ({ global: {}, project, effective: project }),
    write: async (change: { keyPath: string; value: unknown }) => { project[change.keyPath] = change.value; return null; }, catalogHas: async () => true, register: async () => {},
    binding: async (reference: { modelId: string }) => ({ status: 'declared', catalogRevision: 'r', definition: { provider: { id: 'brain', version: 1 }, model: { id: reference.modelId, version: 1, nativeId: reference.modelId, protocols: [{ family: 'stream', version: 'v1', capabilities: [] }] } }, binding: { digest: 'd'.repeat(64) } }),
    activation: async () => null, activate: async () => {}, delivers: () => true, audit: async () => {}, policyRevision: async () => 'p', keyStored: async () => null, service: async () => null } as unknown as ModelConnectPorts;
  const result = await new ModelConnectApplication(ports).connect({ schemaVersion: 1, commandId: 'pull', scopeId: 's', connection: 'brain', model: { pull: 'available' } });
  expect(adapted).toEqual(['new']);
  const old = ErrorRegistry.createError('HEADLESS_PREFLIGHT_FAILED', { params: { check: 'version', reason: 'too-old', version: '2.1.353', minimum: '2.1.354' } });
  const batch = { schemaVersion: 1, commandId: 'batch', scopeId: 's', connection: 'brain', model: { pull: 'available' } };
  const rows = parseProviderCatalogDocument({ ...seed, providers: [{ ...seed.providers[0], models: [model('first', '2.1.354'), model('second', '2.1.285')] }] });
  const audit = vi.fn(ports.audit), write = vi.fn(ports.write), beforeAdapter = vi.fn(async () => {});
  const bulk: ModelConnectPorts = { ...ports, write, audit, beforeAdapter, seed: async () => rows,
    kind: id => ({ ...ports.kind(id)!, connect: { ...ports.kind(id)!.connect!, personOnly: true } }),
    adapter: (id, data) => { if (data.nativeId === 'first') throw old; return ports.adapter(id, data); } };
  for (const fault of [old, ErrorRegistry.createError('HEADLESS_LOGIN_REQUIRED'), ErrorRegistry.createError('HEADLESS_ISOLATION_UNAVAILABLE'),
    ErrorRegistry.createError('HEADLESS_PREFLIGHT_FAILED', { params: { check: 'version', reason: 'unreadable' } })]) {
    await expect(new ModelConnectApplication({ ...bulk, adapter: () => { throw fault; } }).connect(batch)).rejects
      .toMatchObject(fault === old ? { code: 'MODEL_CONNECT_NO_AVAILABLE', models: [{ state: 'cliTooOld' }, { state: 'cliTooOld' }] } : { code: fault.code });
  }
  await expect(new ModelConnectApplication(bulk).connect({ ...batch, model: { nativeId: 'first' } })).rejects.toBe(old);
  const denied = new ModelConnectApplication({ ...bulk, authorizePlan: async plan => {
    expect(plan.selections.map(item => item.reference.modelId)).toEqual(['second']);
    throw ErrorRegistry.createError('POLICY_DENIED');
  } });
  await expect(denied.connect(batch)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(write).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled();
  write.mockResolvedValueOnce({ approvalId: 'approve-pull' });
  const application = new ModelConnectApplication(bulk);
  expect(await application.connect(batch)).toMatchObject({ status: 'approval-pending', reference: { modelId: 'second' },
    approval: { approvalId: 'approve-pull' }, models: [{ nativeId: 'first', state: 'cliTooOld' }] });
  expect(audit).not.toHaveBeenCalled();
  const partial = await application.connect(batch);
  expect(write.mock.calls[1]![0]).toEqual(write.mock.calls[0]![0]);
  expect(partial).toMatchObject({ reference: { modelId: 'second' }, models: [
    { nativeId: 'first', state: 'cliTooOld', version: '2.1.353', minimum: '2.1.354' }, { nativeId: 'second', state: 'connected' }] });
  expect(audit.mock.calls[0]![0].subject).toMatchObject({ reference: { modelId: 'second' } });
  expect(JSON.stringify(project)).not.toContain('first'); expect(beforeAdapter).toHaveBeenCalled();
  expect(result.models).toEqual(expect.arrayContaining([{ nativeId: 'old', state: 'notInCatalog', code: 'MODEL_CONNECT_MODEL_UNKNOWN' }, expect.objectContaining({ nativeId: 'new', state: 'connected' })]));
});

it('reads only affected siblings and preserves carry drift refusals', async () => {
  const provider = { id: 'vendor', version: 1 }, protocol = { family: 'responses', version: 'v1' };
  const model = (id: string) => ({ id, version: 1, nativeId: id, protocols: [{ ...protocol, capabilities: [] }] });
  const start = declareConnectedModel(null, { provider, model: model('sibling') })!;
  const end = declareConnectedModel(start, { provider, model: model('selected') })!;
  const reference = (modelId: string): ModelReference => ({ providerId: provider.id, providerVersion: 1, modelId, modelVersion: 1 });
  const seed = parseProviderCatalogDocument({ ...end, schemaVersion: 2, providers: [{ ...provider,
    channel: { kind: 'http-api', cli: null, aliases: [] }, models: end.providers[0]!.models.map(row => ({ ...row, minCliVersion: null,
      efforts: [], aliases: [], lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null } })) }] });
  const principal = { id: 'local', issuer: 'host', subject: 'owner', assurance: 'os-user' as const, scopeIds: ['s'] };
  const command = { schemaVersion: 1, commandId: 'selected', scopeId: 's', connection: 'vendor', model: { nativeId: 'selected' } };
  const scenarios = [
    { name: 'unaffected', sameRevision: true, readError: 'MODEL_ACTIVATION_UNAVAILABLE' },
    { name: 'affected', readError: 'MODEL_ACTIVATION_UNAVAILABLE' },
    { name: 'technical', writerError: 'MODEL_ACTIVATION_UNAVAILABLE' },
    { name: 'revision drift', writerError: 'MODEL_ACTIVATION_REVISION_CONFLICT' },
    { name: 'policy drift', writerError: 'POLICY_DENIED' },
    { name: 'binding drift', writerError: 'MODEL_ACTIVATION_CATALOG_CONFLICT' },
    // The chat model is already on; a change after the profile write stops the worker write too.
    { name: 'worker drift', current: true },
  ] as const;
  const observed: Record<string, unknown> = {};
  for (const scenario of scenarios) {
    const existing = 'current' in scenario ? end : 'sameRevision' in scenario ? { ...start, revision: end.revision } : start;
    const project: Record<string, unknown> = { provider_catalog: existing };
    const binding = (target: ModelReference) => new ModelBindingApplication({ read: async () => project['provider_catalog'] }).inspect(target);
    const record = async (target: ModelReference): Promise<ModelActivationRecord> => {
      const state = await binding(target);
      if (state.status !== 'declared') throw new Error('fixture binding missing');
      return { schemaVersion: 1, scopeId: 's', reference: target, revision: 1, state: 'active', catalogRevision: state.catalogRevision,
        definition: state.definition, binding: state.binding };
    };
    const sibling = await record(reference('sibling'));
    const writes: string[] = [];
    const workerNeeded = vi.fn(async () => true);
    const ports: ModelConnectPorts = {
      defaults: { requestMaxBytes: 4096, responseMaxBytes: 4096, timeoutMs: 1000, maxInFlight: 1, maxOutputTokens: 100, currency: 'USD', deliveryHeadroomBytes: 512 },
      kind: () => ({ id: 'vendor', available: true, endpoint: { default: 'https://example.test', editable: false }, keyRequired: false, connect: { chatPath: '/chat', seed: 'vendor' } }),
      endpoint: text => text, secretName: () => null, seed: async () => seed, principal: async () => principal,
      layers: async () => ({ global: {}, project, effective: project }), catalogHas: async () => true,
      register: async () => { throw new Error('unexpected registration'); },
      authorizePlan: async () => {}, workerNeeded, workerActivate: async (_reference, _commandId, beforeWrite) => { await beforeWrite?.(); writes.push('worker'); return true; },
      adapter: () => ({ adapter: { id: 'adapter', version: 1, definition: {} }, protocol, tariff: 'unmetered' }),
      ...('current' in scenario ? { beforeWrite: async () => {
        if (writes.includes('provider_invocation_profiles')) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
      } } : {}),
      binding, activation: async target => {
        if (target.modelId === 'selected') return 'current' in scenario ? record(target) : null;
        if ('readError' in scenario) throw ErrorRegistry.createError(scenario.readError);
        return sibling;
      },
      activate: async input => {
        if (input.reference.modelId === 'sibling' && 'writerError' in scenario) throw ErrorRegistry.createError(scenario.writerError);
        writes.push(input.reference.modelId);
      },
      write: async change => { writes.push(change.keyPath); project[change.keyPath] = change.value; return null; },
      delivers: () => true, audit: async () => { writes.push('audit'); }, policyRevision: async () => 'policy',
      keyStored: async () => null, service: async () => null,
    };
    const result = await new ModelConnectApplication(ports).connect(command)
      .then(value => ({ status: value.status, carried: value.steps.carried, notCarried: value.notCarried }),
        (error: { code: string }) => ({ code: error.code }));
    observed[scenario.name] = { result, writes, workerChecks: workerNeeded.mock.calls.length };
  }
  const full = ['provider_catalog', 'provider_invocation_profiles', 'selected', 'worker', 'audit'];
  expect(observed).toEqual({
    unaffected: { result: { status: 'connected', carried: 0, notCarried: [] }, writes: full, workerChecks: 1 },
    affected: { result: { code: 'MODEL_ACTIVATION_UNAVAILABLE' }, writes: [], workerChecks: 0 },
    technical: { result: { status: 'connected', carried: 0, notCarried: [{ reference: reference('sibling'), code: 'MODEL_ACTIVATION_UNAVAILABLE' }] }, writes: full, workerChecks: 1 },
    'revision drift': { result: { code: 'MODEL_ACTIVATION_REVISION_CONFLICT' }, writes: ['provider_catalog'], workerChecks: 1 },
    'policy drift': { result: { code: 'POLICY_DENIED' }, writes: ['provider_catalog'], workerChecks: 1 },
    'binding drift': { result: { code: 'MODEL_ACTIVATION_CATALOG_CONFLICT' }, writes: ['provider_catalog'], workerChecks: 1 },
    'worker drift': { result: { code: 'CONFIG_CONCURRENT_REVISION_HOLD' }, writes: ['provider_invocation_profiles'], workerChecks: 1 },
  });
});
