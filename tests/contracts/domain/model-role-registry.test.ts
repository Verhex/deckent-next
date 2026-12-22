import { readdir, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { CORE_MODEL_ROLES, eligibleRoleModels, decideRoleModel, mergeModelRoleRegistries, modelRoleConfigSchema, modelRoleRegistrySchema, parseProviderCatalogDocument,
  roleModelKey } from '#domain/index.js';
import { modelRoleCoverage } from '#engine/index.js';

// S2 (owner A2, A3, BRAIN1): a separate versioned tier/role registry. Tier is eligibility; activation is permission; a role asks for both.
// The Brain role needs the frontier tier; the only way past it is a named, dated exception that drops once a measured frontier Brain is active.
const overlay = (extra: object) => modelRoleRegistrySchema.parse({ schemaVersion: 1, revision: 'acme-1', roles: [], models: [], exceptions: [], ...extra });
const qwen = { id: 'qwen-interim-brain', version: 1, role: 'brain', channelId: 'local-qwen', modelId: 'Qwen3.8-27B-Q4_K_M', source: 'owner-a3',
  declaredOn: '2026-10-20', expiresOn: '2026-11-10' };
const opus = { channelId: 'anthropic-api', modelId: 'claude-opus-5-5' };
const none = new Set<string>();

it('the Core seed names exactly the owner Brain list as frontier Brain rows, and declares the six roles', () => {
  const policy = mergeModelRoleRegistries(CORE_MODEL_ROLES, []);
  expect(Object.fromEntries(policy.roles.map(row => [row.id, 'minimumTier' in row ? row.minimumTier : row.admits]))).toEqual({ brain: 'frontier', worker: 'worker',
    'recovery-decision': 'frontier', 'memory-evaluator': 'frontier', 'beuser-walker': 'connected', 'beuser-evaluator': 'connected' });
  const brain = eligibleRoleModels(policy, 'brain', { today: '2026-10-23', active: none });
  expect(new Set(brain.map(row => row.modelId))).toEqual(new Set(['claude-opus-5-6', 'anthropic/claude-opus-5.6', 'claude-opus-5-5', 'claude-fable-5-2', 'gpt-6.1-sol', 'gpt-6.2-sol', 'anthropic/claude-opus-5.5',
    'anthropic/claude-fable-5.1', 'openai/gpt-6.1-sol', 'gpt-6.3-astra', 'openai/gpt-6.3-astra']));
  expect(brain.every(row => row.tier === 'frontier' && row.basis === 'tier' && row.active === false)).toBe(true);
  for (const channelId of ['anthropic-api', 'claude-cli-subscription', 'openrouter-api']) for (const family of ['opus', 'sonnet']) {
    const modelId = channelId === 'openrouter-api' ? `anthropic/claude-${family}-5.6` : `claude-${family}-5-6`;
    const previous = policy.models.find(row => row.channelId === channelId && row.modelId === modelId.slice(0, -1) + '5');
    expect(policy.models.find(row => row.channelId === channelId && row.modelId === modelId)).toEqual({ ...previous, modelId, version: 1 });
  }
  // gpt-6-astra stays a reviewing worker by owner decision (ANALIZ-ATAMA-TIER :71): frontier tier, no Brain role.
  expect(policy.models.find(row => row.modelId === 'gpt-6-astra' && row.channelId === 'codex-cli-subscription')).toMatchObject({ tier: 'frontier', roles: ['worker'] });
  expect(policy.models.filter(row => row.modelId === 'gpt-6.2-sol')).toEqual([{ channelId: 'codex-cli-subscription', modelId: 'gpt-6.2-sol', version: 1,
    tier: 'frontier', roles: ['brain', 'worker', 'recovery-decision', 'memory-evaluator'] }]);
  expect(policy.models.filter(row => row.modelId === 'gpt-6.2-astra')).toEqual([{ channelId: 'codex-cli-subscription', modelId: 'gpt-6.2-astra', version: 1,
    tier: 'frontier', roles: ['worker'] }]);
  for (const channelId of ['codex-cli-subscription', 'openai-api', 'openrouter-api']) {
    const id = channelId === 'openrouter-api' ? 'openai/gpt-6.3-astra' : 'gpt-6.3-astra';
    const target = { channelId, modelId: id }, today = '2026-12-18';
    const roles = ['brain', 'worker', 'recovery-decision', 'memory-evaluator'];
    expect(policy.models.find(row => roleModelKey(row) === roleModelKey(target))).toEqual({ ...target, version: 2, tier: 'frontier', roles });
    for (const role of roles) {
      expect(decideRoleModel(policy, role, target, { today, active: none })).toEqual({ state: 'refused', reason: 'not-active' });
      expect(decideRoleModel(policy, role, target, { today, active: new Set([roleModelKey(target)]) })).toEqual({ state: 'eligible', basis: 'tier', tier: 'frontier' });
    }
    // An installation pinning Astra to worker must explicitly review and target the new Core row.
    const workerOnly = (previousVersion: number) => overlay({ models: [{ ...target, tier: 'frontier', roles: ['worker'],
      version: previousVersion + 1, override: { previousVersion } }] });
    expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [workerOnly(1)])).toThrow(expect.objectContaining({ code: 'MODEL_ROLE_OVERRIDE_DENIED' }));
    const restricted = mergeModelRoleRegistries(CORE_MODEL_ROLES, [workerOnly(2)]);
    const scope = { today, active: new Set([roleModelKey(target)]) };
    expect(decideRoleModel(restricted, 'worker', target, scope)).toMatchObject({ state: 'eligible' });
    for (const role of ['brain', 'recovery-decision', 'memory-evaluator']) {
      expect(decideRoleModel(restricted, role, target, scope)).toEqual({ state: 'refused', reason: 'role-not-held' });
    }
  }
  // Recovery and same-billing memory evaluation consume this order when both candidates are callable and otherwise eligible.
  const apiKey = (modelId: string) => roleModelKey({ channelId: 'openai-api', modelId });
  const apiOrder = (role: string, ...models: string[]) => eligibleRoleModels(policy, role, { today: '2026-12-18', active: new Set(models.map(apiKey)) })
    .filter(row => row.active).map(row => row.modelId);
  for (const role of ['recovery-decision', 'memory-evaluator']) {
    expect(apiOrder(role, 'gpt-6.1-sol')).toEqual(['gpt-6.1-sol']);
    expect(apiOrder(role, 'gpt-6.1-sol', 'gpt-6.3-astra')).toEqual(['gpt-6.3-astra', 'gpt-6.1-sol']);
  }
  expect(CORE_MODEL_ROLES.exceptions).toEqual([]);
  // FABLE52: the old id stays selectable in the catalog, but no longer receives the shipped role defaults.
  expect(policy.models.some(row => row.modelId === 'claude-fable-5-1')).toBe(false);
  expect(policy.models.some(row => row.measured !== undefined)).toBe(false);
});

it('every Core role row names a packaged catalog model; a packaged model without a row is shown pending and fails closed (M2)', async () => {
  // Owner 2026-10-23 (M2): a new catalog model is a data update. It needs no seed edit in the same change: until a person assigns its tier and
  // roles (`deckent models roles set`) it shows as pending and no role may use it.
  const dir = new URL('../../../assets/model-catalog/', import.meta.url), packaged: { channelId: string; modelId: string }[] = [];
  for (const name of (await readdir(dir)).filter(file => file.endsWith('.json'))) {
    const document = parseProviderCatalogDocument(JSON.parse(await readFile(new URL(name, dir), 'utf8')));
    for (const provider of document.providers) for (const model of provider.models) packaged.push({ channelId: provider.id, modelId: model.nativeId });
  }
  const keys = new Set(packaged.map(roleModelKey));
  expect(CORE_MODEL_ROLES.models.filter(row => !keys.has(roleModelKey(row)))).toEqual([]);
  const policy = mergeModelRoleRegistries(CORE_MODEL_ROLES, []);
  const facts = packaged.map(row => ({ ...row, displayName: null, maker: null, pricing: null }));
  const coverage = modelRoleCoverage(policy, facts);
  expect(coverage.map(roleModelKey)).toEqual(packaged.map(roleModelKey));
  for (const row of coverage) {
    const held = policy.models.some(entry => roleModelKey(entry) === roleModelKey(row));
    expect(row.state).toBe(held ? 'assigned' : 'pending');
    if (!held) expect(decideRoleModel(policy, 'brain', row, { today: '2026-10-23', active: new Set([roleModelKey(row)]) })).toEqual({ state: 'refused', reason: 'model-unknown' });
  }
});

it('refuses a worker-tier Brain, an unknown model, a frontier row without the role and an unregistered role, typed', () => {
  const policy = mergeModelRoleRegistries(CORE_MODEL_ROLES, []), today = '2026-10-23';
  expect(decideRoleModel(policy, 'brain', { channelId: 'anthropic-api', modelId: 'claude-sonnet-5-5' }, { today, active: new Set([roleModelKey({ channelId: 'anthropic-api', modelId: 'claude-sonnet-5-5' })]) }))
    .toEqual({ state: 'refused', reason: 'tier' });
  expect(decideRoleModel(policy, 'brain', { channelId: 'local-vllm', modelId: 'qwen3-8b' }, { today, active: none })).toEqual({ state: 'refused', reason: 'model-unknown' });
  expect(decideRoleModel(policy, 'brain', { channelId: 'codex-cli-subscription', modelId: 'gpt-6-astra' }, { today, active: none })).toEqual({ state: 'refused', reason: 'role-not-held' });
  expect(decideRoleModel(policy, 'auditor', opus, { today, active: none })).toEqual({ state: 'refused', reason: 'role-unknown' });
  expect(() => eligibleRoleModels(policy, 'auditor', { today, active: none })).toThrow(expect.objectContaining({ code: 'MODEL_ROLE_NOT_REGISTERED' }));
  // Eligible but not active: permission is the activation's, never assumed.
  expect(decideRoleModel(policy, 'brain', opus, { today, active: none })).toEqual({ state: 'refused', reason: 'not-active' });
  expect(decideRoleModel(policy, 'brain', opus, { today, active: new Set([roleModelKey(opus)]) })).toMatchObject({ state: 'eligible', basis: 'tier', tier: 'frontier' });
});

it('a connected role (BeUser, owner 2026-10-31) takes every active catalog model without a row; tiered roles are unchanged', () => {
  const policy = mergeModelRoleRegistries(CORE_MODEL_ROLES, []), today = '2026-10-31', local = { channelId: 'local-vllm', modelId: 'qwen3-8b' };
  const catalog = [local, opus, local], active = new Set([roleModelKey(local)]);
  for (const role of ['beuser-walker', 'beuser-evaluator']) {
    expect(eligibleRoleModels(policy, role, { today, active, catalog })).toEqual([{ ...local, tier: null, basis: 'connected', active: true }, { ...opus, tier: 'frontier', basis: 'connected', active: false }]);
    expect(decideRoleModel(policy, role, local, { today, active, catalog })).toEqual({ state: 'eligible', basis: 'connected', tier: null });
    expect(decideRoleModel(policy, role, opus, { today, active, catalog })).toEqual({ state: 'refused', reason: 'not-active' });
    expect(decideRoleModel(policy, role, local, { today, active })).toEqual({ state: 'refused', reason: 'model-unknown' });
  }
  expect(decideRoleModel(policy, 'brain', local, { today, active, catalog })).toEqual({ state: 'refused', reason: 'model-unknown' });
  // An installation row naming a connected role still merges at any tier and grants nothing more; a role is tiered or connected, never both.
  const tolerated = mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ models: [{ ...local, version: 1, tier: 'worker', roles: ['beuser-walker'] }] })]);
  expect(decideRoleModel(tolerated, 'beuser-walker', local, { today, active: none, catalog })).toEqual({ state: 'refused', reason: 'not-active' });
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), roles: [{ id: 'auditor', minimumTier: 'frontier', admits: 'connected' }] }).success).toBe(false);
});

it('honours the interim Qwen exception only while it is declared and inside its dates, and drops it once a measured frontier Brain is active', () => {
  const target = { channelId: qwen.channelId, modelId: qwen.modelId }, key = roleModelKey(target);
  const declared = mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ exceptions: [qwen] })]);
  expect(decideRoleModel(declared, 'brain', target, { today: '2026-10-23', active: new Set([key]) })).toEqual({ state: 'eligible', basis: 'exception', tier: null, exceptionId: qwen.id, expiresOn: qwen.expiresOn });
  for (const today of ['2026-10-19', '2026-11-11']) expect(decideRoleModel(declared, 'brain', target, { today, active: new Set([key]) })).toEqual({ state: 'refused', reason: 'exception-not-current' });
  // Not declared: the same model is simply unknown.
  expect(decideRoleModel(mergeModelRoleRegistries(CORE_MODEL_ROLES, []), 'brain', target, { today: '2026-10-23', active: new Set([key]) })).toEqual({ state: 'refused', reason: 'model-unknown' });
  // An unmeasured active frontier Brain does not drop it; a measured one does (A3), and the read port then lists only the frontier row.
  const measured = { ...opus, version: 2, tier: 'frontier', roles: ['brain', 'worker', 'recovery-decision', 'memory-evaluator'], measured: { on: '2026-10-22', source: 'h5-measurement' },
    override: { previousVersion: 1 } };
  expect(decideRoleModel(declared, 'brain', target, { today: '2026-10-23', active: new Set([key, roleModelKey(opus)]) })).toMatchObject({ state: 'eligible', basis: 'exception' });
  const after = mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ models: [measured], exceptions: [qwen] })]);
  expect(decideRoleModel(after, 'brain', target, { today: '2026-10-23', active: new Set([key, roleModelKey(opus)]) })).toEqual({ state: 'refused', reason: 'exception-dropped' });
  expect(decideRoleModel(after, 'brain', target, { today: '2026-10-23', active: new Set([key]) })).toMatchObject({ state: 'eligible', basis: 'exception' });
  expect(eligibleRoleModels(after, 'brain', { today: '2026-10-23', active: new Set([key, roleModelKey(opus)]) }).filter(row => row.active).map(row => row.modelId)).toEqual(['claude-opus-5-5']);
  // An exception is always dated and time-boxed by the registry bound; it never grants a role the registry does not declare.
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), exceptions: [{ ...qwen, expiresOn: undefined }] }).success).toBe(false);
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), exceptions: [{ ...qwen, expiresOn: '2026-10-19' }] }).success).toBe(false);
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), exceptions: [{ ...qwen, expiresOn: '2027-10-20' }] }).success).toBe(false);
  expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ exceptions: [{ ...qwen, role: 'auditor' }] })])).toThrow(expect.objectContaining({ code: 'MODEL_ROLE_NOT_REGISTERED' }));
});

it('an overlay changes a Core row or exception only by compare-and-set; it never redefines a role or lets a worker tier hold a frontier role', () => {
  const sonnet = { channelId: 'anthropic-api', modelId: 'claude-sonnet-5-5', version: 2, tier: 'frontier', roles: ['brain'] };
  const denied = (extra: object) => expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay(extra)])).toThrow(expect.objectContaining({ code: 'MODEL_ROLE_OVERRIDE_DENIED' }));
  denied({ models: [sonnet] });
  denied({ models: [{ ...sonnet, version: 3, override: { previousVersion: 2 } }] });
  denied({ models: [{ channelId: 'acme', modelId: 'acme-1', version: 2, tier: 'worker', roles: ['worker'], override: { previousVersion: 1 } }] });
  denied({ roles: [{ id: 'brain', minimumTier: 'worker' }] });
  const second = overlay({ revision: 'acme-2', exceptions: [{ ...qwen, version: 2 }] });
  expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ exceptions: [qwen] }), second])).toThrow(expect.objectContaining({ code: 'MODEL_ROLE_OVERRIDE_DENIED' }));
  // The compare-and-set path is the only one that changes a Core row; it is visible as a revision tuple.
  const raised = mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ models: [{ ...sonnet, override: { previousVersion: 1 } }] })]);
  expect(raised.revision).toBe(JSON.stringify([CORE_MODEL_ROLES.revision, 'acme-1']));
  expect(decideRoleModel(raised, 'brain', sonnet, { today: '2026-10-23', active: new Set([roleModelKey(sonnet)]) })).toMatchObject({ state: 'eligible', basis: 'tier' });
  // Tier is checked against the role's minimum after the merge: a worker-tier row can never hold the Brain role.
  expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ models: [{ channelId: 'acme', modelId: 'acme-1', version: 1, tier: 'worker', roles: ['brain'] }] })]))
    .toThrow(expect.objectContaining({ code: 'MODEL_ROLE_TIER_INVALID' }));
  expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ models: [{ channelId: 'acme', modelId: 'acme-1', version: 1, tier: 'frontier', roles: ['auditor'] }] })]))
    .toThrow(expect.objectContaining({ code: 'MODEL_ROLE_NOT_REGISTERED' }));
  // A new role an Enterprise overlay adds is usable; the Core seed itself never claims an override.
  const added = mergeModelRoleRegistries(CORE_MODEL_ROLES, [overlay({ roles: [{ id: 'auditor', minimumTier: 'frontier' }],
    models: [{ channelId: 'acme', modelId: 'acme-1', version: 1, tier: 'frontier', roles: ['auditor'] }] })]);
  expect(eligibleRoleModels(added, 'auditor', { today: '2026-10-23', active: none }).map(row => row.modelId)).toEqual(['acme-1']);
  expect(() => mergeModelRoleRegistries({ ...CORE_MODEL_ROLES, models: [{ ...CORE_MODEL_ROLES.models[0]!, override: { previousVersion: 1 }, version: 2 }] }, []))
    .toThrow(expect.objectContaining({ code: 'MODEL_ROLE_OVERRIDE_DENIED' }));
  // Duplicate keys inside one document are refused before any merge; an empty object is not a section (never synthesized by defaults).
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), models: [sonnet, sonnet] }).success).toBe(false);
  expect(modelRoleConfigSchema.safeParse({}).success).toBe(false);
  expect(modelRoleConfigSchema.parse({ schemaVersion: 1, overlays: [] })).toEqual({ schemaVersion: 1, overlays: [] });
  for (const origin of ['person-assignment', 'policy'] as const) {
    const typed = overlay({ origin });
    expect(typed.origin).toBe(origin);
    expect(() => mergeModelRoleRegistries(CORE_MODEL_ROLES, [typed])).not.toThrow();
  }
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), origin: 'unknown' }).success).toBe(false);
  expect(modelRoleRegistrySchema.safeParse({ ...overlay({}), origin: null }).success).toBe(false);
});
