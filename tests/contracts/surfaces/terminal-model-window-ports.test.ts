import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { requestedModel } from '#surfaces/core/terminal-provider/index.js';
import { modelPanelSource, providerPanelPort } from '#surfaces/core/cli-terminal/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { t } from '#platform/index.js';
import type { BudgetPanelPort, ConfigPanelOutcome, ModelPanelChoice, ModelPanelSource, ModelPanelView } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// FOLLOWUPS 2026-10-09 item 1: the real workline (in-memory TTY) rebuilt the host's `/model` source and dropped its optional `budget` and
// `resolveShadow` ports, so `/model` never showed "Create budget" nor the shadow remove/align choice. Panel-only tests passed the ports
// straight to the window and could not see it; this one goes through `useWorklineSettings`.
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });
const DOWN = '\u001B[B', ENTER = '\r';
const ref = (modelId: string) => ({ providerId: 'local-openai', providerVersion: 1, modelId, modelVersion: 1 });
const MODELS: ModelPanelView = { title: 'Models · scope', notes: [], defaultBlocked: null, choices: [
  { reference: ref('chat'), label: 'chat', detail: 'ready', group: 'local-openai', blocked: null, configured: true, exact: 'EXACT-chat', command: null },
  { reference: ref('fast'), label: 'fast', detail: 'ready', group: 'local-openai', blocked: null, configured: false, exact: 'EXACT-fast', command: null }] };
const streamTurn = async function* () { yield { kind: 'text' as const, text: 'ok' }; yield { kind: 'done' as const, finish: 'stop' as const }; };

function source() {
  const asked: string[] = [], budgetRequests: unknown[] = [];
  const budget: BudgetPanelPort = { inspect: async () => ({ action: 'create', current: null, note: null, frozen: false, presets: [5, 10, 25, 50, 100], min: 1, max: 1000, step: 1, start: 5 }),
    apply: async request => { budgetRequests.push(request); return { ok: true, line: `Budget set: ${request.usd} USD` }; } };
  const model: ModelPanelSource = { inspect: async () => MODELS, budget,
    makeDefault: async (): Promise<ConfigPanelOutcome> => ({ status: 'applied', lines: ['Default saved'], approvalId: null, shadow: { projectModel: 'team-model' } }),
    resolveShadow: async (_choice: ModelPanelChoice, action: 'remove' | 'align') => { asked.push(action); return { status: 'applied', lines: ['PROJECT-MODEL-REMOVED'], approvalId: null }; } };
  return { model, asked, budgetRequests };
}
function open(model: ModelPanelSource) {
  const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, streamTurn, panels: { ports: { model }, labels: terminalPanelLabels('en') } }, 120);
  mounted.push(view.instance);
  return view;
}

describe('/model in the workline carries the host budget and shadow ports', () => {
  it('shows "Create budget" first and its presets; the budget goes through the host port', async () => {
    const { model, budgetRequests } = source(), view = open(model);
    await settle(40);
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
    await until(() => view.stdout.frame.includes('Create budget'), 'budget row');
    await settle(60);
    view.stdin.write(ENTER);
    await until(() => view.stdout.frame.includes('25 USD'), 'budget presets');
    for (const key of [DOWN, DOWN, ENTER]) { view.stdin.write(key); await settle(30); }
    await until(() => view.stdout.frame.includes("Set this scope's shared budget to 25 USD?"), 'budget confirm');
    expect(budgetRequests).toEqual([]);
    view.stdin.write(ENTER);
    await until(() => budgetRequests.length === 1, 'budget applied');
    expect(budgetRequests).toEqual([{ action: 'create', usd: 25, unfreeze: false }]);
  });

  it('a shadowing project model offers remove / align in the same window and the answer reaches the host port', async () => {
    const { model, asked } = source(), view = open(model);
    await settle(40);
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Create budget'), 'model window with budget row');
    await settle(60);
    // Rows: Create budget, chat, fast. Pick fast, then "this session and the user default".
    for (const key of [DOWN, DOWN, ENTER]) { view.stdin.write(key); await settle(30); }
    for (const key of [DOWN, ENTER]) { view.stdin.write(key); await settle(30); }
    await until(() => view.stdout.frame.includes("Remove the project's model (your default applies)"), 'shadow choice');
    expect(view.stdout.frame).toContain("Make the project's model this one too");
    // The choice is drawn before its key handler mounts (Ink registers input in an effect): let it settle, as before the budget ENTER above.
    await settle(60); view.stdin.write(ENTER);
    await until(() => asked.length === 1, 'shadow answered');
    expect(asked).toEqual(['remove']);
  });

  it('F2-1 (owner 2026-11-08): "Use as Brain model" reaches the host setBrain port through the workline and the window closes with its line', async () => {
    const asked: Array<[string, string]> = [];
    const fixes = [{ id: 'brain-global', label: 'USE-AS-BRAIN-DEFAULT' }];
    const model: ModelPanelSource = { inspect: async () => ({ ...MODELS, choices: MODELS.choices.map(choice => ({ ...choice, fixes })) }),
      setBrain: async (choice: ModelPanelChoice, layer: 'global' | 'project') => { asked.push([choice.reference.modelId, layer]); return { status: 'applied', lines: ['BRAIN-SAVED'], approvalId: null }; } };
    const view = open(model);
    await settle(40);
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
    await settle(60);
    view.stdin.write(ENTER);
    await until(() => view.stdout.frame.includes('USE-AS-BRAIN-DEFAULT'), 'brain row');
    await settle(60);
    view.stdin.write(DOWN); await settle(30); view.stdin.write(ENTER);
    await until(() => asked.length === 1, 'setBrain called');
    expect(asked).toEqual([['chat', 'global']]);
    await until(() => view.stdout.frame.includes('BRAIN-SAVED'), 'outcome line');
  });

  it('a host without the optional ports shows neither row', async () => {
    const view = open({ inspect: async () => MODELS });
    await settle(40);
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
    await settle(60);
    expect(view.stdout.frame).not.toContain('Create budget');
  });

  it('carries workspace selection through the workline, confirms the discovered ID and reaches the governed config write', async () => {
    const applied: unknown[] = [], listed: string[] = [];
    const view = open({ inspect: async () => MODELS, workspace: {
      inspect: async () => [{ id: 'profile', label: 'chat', detail: 'unselected' }],
      list: async id => { listed.push(id); return [{ id: 'wrkspc_Selected', name: 'Team' }]; },
      apply: async (id, workspaceId) => { applied.push({ id, workspaceId }); return { status: 'applied', lines: ['Workspace selected'], approvalId: null }; },
    } });
    await settle(40); view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Select provider workspace'), 'workspace entry');
    await settle(60); view.stdin.write(ENTER);
    await until(() => view.stdout.frame.includes('unselected'), 'profile choices');
    await settle(60); view.stdin.write(ENTER);
    await until(() => view.stdout.frame.includes('wrkspc_Selected'), 'discovered workspace choices');
    expect(listed).toEqual(['profile']); expect(applied).toEqual([]);
    await settle(60); view.stdin.write(ENTER);
    await until(() => view.stdout.frame.includes('Use Team (wrkspc_Selected)'), 'workspace confirmation');
    expect(applied).toEqual([]); await settle(60); view.stdin.write('y');
    await until(() => applied.length === 1, 'governed workspace write');
    expect(applied).toEqual([{ id: 'profile', workspaceId: 'wrkspc_Selected' }]);
  });
});

it('a model repair binds the displayed catalog digest and refuses a changed binding before admission', async () => {
  let revision = 'catalog-1', digest = 'a'.repeat(64); const admitted: unknown[] = [];
  const reference = ref('chat');
  const source = modelPanelSource('/fixture', 'scope', {
    inspectDeclaredModels: async () => ({ schemaVersion: 1, status: 'declared', availability: 'not-observed', catalog: { schemaVersion: 1, revision,
      providers: [{ id: 'local-openai', version: 1, models: [{ id: 'chat', version: 1, nativeId: 'chat', protocols: [{ family: 'chat', version: 'v1', capabilities: [] }] }] }] } }),
    inspectModelActivation: async () => ({ schemaVersion: 1, scopeId: 'scope', reference, activation: null, availability: 'not-observed' }),
    inspectModelBinding: async () => ({ schemaVersion: 1, status: 'declared', reference, catalogRevision: revision,
      definition: { provider: { id: 'local-openai', version: 1 }, model: { id: 'chat', version: 1, nativeId: 'chat', protocols: [{ family: 'chat', version: 'v1', capabilities: [] }] } },
      binding: { encodingVersion: 1, algorithm: 'sha256', digest } }),
    admitModelActivation: async (_root, command) => { admitted.push(command); return {} as never; },
  }, {}, 'en');
  const shown = (await source.inspect()).choices[0]!;
  revision = 'catalog-2'; digest = 'b'.repeat(64);
  await expect(source.fix!(shown, 'activate')).rejects.toMatchObject({ code: 'MODEL_ACTIVATION_REVISION_CONFLICT' });
  expect(admitted).toEqual([]);
  await source.fix!((await source.inspect()).choices[0]!, 'activate');
  expect(admitted).toEqual([expect.objectContaining({ action: 'activate', catalogRevision: 'catalog-2', expectedBinding: { encodingVersion: 1, algorithm: 'sha256', digest } })]);
});

it('shows preview, plan billing and the registry management URL only for the selected SIWC channel', async () => {
  let invocable = true;
  const reference = ref('chat'), usageUrl = 'https://example.test/plan-settings';
  const source = modelPanelSource('/fixture', 'scope', {
    siwc: { connection: 'chatgpt-fixture', usageUrl, execute: async () => ({}) },
    providerConnect: { kinds: [{ id: 'chatgpt-fixture', catalogProviderId: reference.providerId, labelKey: 'tui.provider.kind.chatgptLogin' }] } as never,
    inspectDeclaredModels: async () => ({ schemaVersion: 1, status: 'declared', availability: 'not-observed', catalog: { schemaVersion: 1, revision: 'catalog',
      providers: [{ id: reference.providerId, version: 1, models: [{ id: 'chat', version: 1, nativeId: 'chat', protocols: [{ family: 'chat', version: 'v1', capabilities: [] }] }] }] } }),
    inspectInvocableModels: async () => ({ schemaVersion: 1, scopeId: 'scope', models: [{ reference, label: 'chat', nativeId: 'chat', catalogRevision: 'catalog',
      bindingDigest: 'a'.repeat(64), availability: invocable ? { invocable: true, reason: null } : { invocable: false, reason: { kind: 'no-credential', code: 'MODEL_INVOCATION_CREDENTIAL_UNAVAILABLE' } } }] }),
  }, {}, 'tr');
  const shown = (await source.inspect()).choices[0]!;
  expect(shown.detail).toContain('önizleme'); expect(shown.detail).toContain('ChatGPT planı kullanılıyor'); expect(shown.command).toContain(usageUrl);
  invocable = false;
  expect((await source.inspect()).choices[0]!.detail).not.toContain('ChatGPT planı kullanılıyor');
});

it('N2: a discovered model reads as its own name and its connection kind, never the hash ids (the exact reference stays in details)', async () => {
  const provider = `local-openai-${'29a0c9bc'.repeat(4)}`, model = `model-${'6cfaea59'.repeat(4)}`;
  const reference = { providerId: provider, providerVersion: 1, modelId: model, modelVersion: 1 };
  const source = modelPanelSource('/fixture', 'scope', {
    providerConnect: { kinds: [{ id: 'local-openai', labelKey: 'tui.provider.kind.localOpenai' }] } as never,
    inspectDeclaredModels: async () => ({ schemaVersion: 1, status: 'declared', availability: 'not-observed', catalog: { schemaVersion: 1, revision: 'catalog',
      providers: [{ id: provider, version: 1, models: [{ id: model, version: 1, nativeId: 'fixture-small', protocols: [{ family: 'chat', version: 'v1', capabilities: [] }] }] }] } }),
    inspectInvocableModels: async () => ({ schemaVersion: 1, scopeId: 'scope', models: [{ reference, label: model, nativeId: 'fixture-small', catalogRevision: 'catalog',
      bindingDigest: 'a'.repeat(64), availability: { invocable: true, reason: null } }] }),
  }, {}, 'en');
  const shown = (await source.inspect()).choices[0]!;
  expect(shown.label).toBe('fixture-small'); expect(shown.providerLabel).not.toMatch(/[0-9a-f]{32}/u); expect(shown.providerLabel).toBeTruthy();
  expect(shown.exact).toContain(model);
  // A model connected by signing in names its connection, never the menu's action that made it ("Sign in with Claude").
  for (const locale of ['en', 'tr'] as const) {
    const claude = { providerId: 'claude-cli-subscription', providerVersion: 1, modelId: 'sonnet', modelVersion: 1 };
    const signedIn = modelPanelSource('/fixture', 'scope', {
      providerConnect: { kinds: [{ id: 'claude-cli-subscription', labelKey: 'tui.provider.kind.claudeCliSubscription', headlessLogin: true }] } as never,
      inspectDeclaredModels: async () => ({ schemaVersion: 1, status: 'declared', availability: 'not-observed', catalog: { schemaVersion: 1, revision: 'catalog',
        providers: [{ id: claude.providerId, version: 1, models: [{ id: 'sonnet', version: 1, nativeId: 'claude-sonnet', protocols: [{ family: 'chat', version: 'v1', capabilities: [] }] }] }] } }),
      inspectInvocableModels: async () => ({ schemaVersion: 1, scopeId: 'scope', models: [{ reference: claude, label: 'sonnet', nativeId: 'claude-sonnet', catalogRevision: 'catalog',
        bindingDigest: 'a'.repeat(64), availability: { invocable: true, reason: null } }] }),
    }, {}, locale);
    const row = (await signedIn.inspect()).choices[0]!;
    expect(row.providerLabel).toBe(t('tui.provider.connection.claudeCliSubscription', {}, locale));
    expect(row.providerLabel).not.toBe(t('tui.provider.kind.claudeCliSubscription', {}, locale));
  }
});

// BeUser re-walk on the built binary (3t RED): the workline rebuilt the `/model` port without `provider`, so the empty list's "Connect a model…" row
// never appeared in the real terminal although the panel-only test passed. Through `useWorklineSettings` here.
it('an empty /model in the workline offers "Connect a model…" first and Enter opens the provider window', async () => {
  const empty: ModelPanelView = { title: 'Models · scope', notes: ['No model is connected yet.'], defaultBlocked: null, choices: [] };
  // Owner 2026-11-08 (F2-18): a key pasted into the provider window's masked entry reaches the provider port, never the chat composer under it.
  const keys: string[] = [], CANARY = 'sk-paste-canary-7b2e';
  const kind = { id: 'anthropic-api', label: 'Anthropic API', detail: 'not connected', blocked: null, keyName: 'DECKENT_ANTHROPIC_KEY', keyStored: false, endpointEditable: false,
    endpointDefault: 'https://api.anthropic.com', keyRequired: true, endpointChoices: [], models: [], modelBlocked: null };
  const provider = { inspect: async () => ({ title: 'PROVIDERS-WINDOW', kinds: [kind], notes: [] }), endpoint: () => ({ ok: false as const, reason: '-' }),
    connect: async (request: { key: string | null }) => { keys.push(request.key ?? ''); return { stored: true, title: 'KEY-STORED', lines: [] }; },
    disconnect: async () => [], transparency: [], keyName: () => 'DECKENT_ANTHROPIC_KEY' } as unknown as NonNullable<ModelPanelSource['provider']>;
  const view = open({ inspect: async () => empty, provider, budget: source().model.budget! });
  await settle(40);
  view.stdin.write(`/model${ENTER}`);
  await until(() => view.stdout.frame.includes('Connect a model…'), 'connect row');
  expect(view.stdout.frame.indexOf('Connect a model…')).toBeLessThan(view.stdout.frame.indexOf('Create budget'));
  await settle(60);
  view.stdin.write(ENTER);
  await until(() => view.stdout.frame.includes('PROVIDERS-WINDOW'), 'provider window');
  expect(view.stdout.frame).not.toContain('25 USD');
  await settle(60); view.stdin.write(`Anthropic${ENTER}`); await settle(80); view.stdin.write(ENTER);
  await until(() => view.stdout.frame.includes('API key'), 'key entry');
  await settle(60); view.stdin.write(`\u001b[200~${CANARY}\u001b[201~`);
  await until(() => view.stdout.frame.includes('•'.repeat(CANARY.length)), 'pasted key masked in the entry');
  // Astra 3052 R1: with the composer focused (Ctrl+O) a paste goes only to the composer; back in the window the entry still holds the key alone.
  view.stdin.write('\u000f'); await settle(80); view.stdin.write('\u001b[200~COMPOSER-ONLY\u001b[201~'); await settle(80);
  expect(view.stdout.frame).not.toContain('•'.repeat(CANARY.length + 1));
  view.stdin.write('\u000f'); await settle(80);
  await until(() => view.stdout.frame.includes('•'.repeat(CANARY.length)), 'entry unchanged after the composer paste');
  expect(view.stdout.frame).not.toContain('•'.repeat(CANARY.length + 1));
  view.stdin.write(ENTER);
  await until(() => keys.length === 1, 'key reached the provider port');
  expect(keys).toEqual([CANARY]);
  expect(view.stdout.frame).not.toContain(CANARY);
});

function subscription(channelId = 'codex-cli-subscription', previous = 'gpt-6.1-sol', next = 'gpt-6.2-sol') {
  const cli = { executable: '/fixture/cli', configDir: '/fixture/account' };
  const profile = (modelId: string) => ({ schemaVersion: 2, id: modelId, scopeId: 'scope', version: 1, billingAxis: 'subscription',
    reference: { ...ref(modelId.replace(/^claude-/u, '')), providerId: channelId }, bindingDigest: 'b'.repeat(64), protocol: { family: 'cli', version: 'v1' },
    adapter: { id: 'native-cli-headless', version: 1, definition: { ...cli, schemaVersion: 1, ownerUid: 1, stateDir: '/fixture/state', minCliVersion: '1.0.0', delegatedUse: null } },
    allocation: { id: 'a', maxCalls: null, maxInFlight: 1 }, limits: { requestMaxBytes: 1024, responseMaxBytes: 1024, timeoutMs: 1000 } });
  const profiles = [profile(previous)];
  const entry = (modelId: string) => ({ modelId, activation: null as null | { state: string }, chatState: 'active',
    model: { id: profile(modelId).reference.modelId, version: 1, nativeId: modelId, familyId: 'untrusted', generation: [99, 99], lifecycle: { state: 'active', retiredOn: null } } });
  const base = entry(previous), target = entry(next); base.activation = { state: 'active' };
  const channel = { channelId, access: 'allowed', providerVersion: 1, activation: { state: 'active' }, models: [base] };
  const kind = { id: channelId, labelKey: 'tui.provider.kind.codexCli', presentation: 'hidden', secretName: null, billing: 'subscription', available: true, headlessLogin: true, blocked: null, models: [], detail: '', modelBlocked: null, keyName: null };
  const model = modelPanelSource('/fixture', 'scope', { providerConnect: { kinds: [kind] } as never,
    openModelInspection: async () => ({ config: { provider_invocation_profiles: { profiles } }, dispose() {}, host: {
      inspectDeclaredModels: async () => ({ status: 'declared', catalog: { providers: [{ id: channelId, version: 1, models: [{ ...base.model, protocols: [] }] }] } }),
      inspectModelActivation: async () => ({ activation: base.activation }),
      inspectModelCatalog: async () => ({ scopeId: 'scope', channels: [channel] }) } } as never) }, {}, 'tr');
  const writes: unknown[] = [];
  const provider = providerPanelPort('/fixture', 'scope', { providerConnect: { kinds: [kind], loginDir: async () => ({ owned: '/fixture/owned' }),
    login: async () => { throw new Error('unexpected login'); } } as never,
    connectModel: async (_root, command) => {
      writes.push(command);
      return { status: 'connected', reference: profile(next).reference, notCarried: [], carriedModels: [], steps: {}, tariff: 'unmetered',
        cli: { configDir: cli.configDir, owned: true, delegate: ['ai'] } } as never;
    } }, {}, 'tr', String);
  return { model, provider, writes, channel, cli, profiles, target, addLogin(modelId: string) {
    const other = profile(modelId);
    other.adapter.definition.configDir = '/other';
    profiles.push(other);
    channel.models.push({ ...entry(modelId), activation: { state: 'active' } });
  }, bind: () => { profiles.push(profile(next)); channel.models.push(target); } };
}

it('finds subscription names inside requests in either language without guessing a target', () => {
  const codex = { channelId: 'codex-cli-subscription' }, claude = { channelId: 'claude-cli-subscription' };
  for (const words of ['yeni modeli ekle lütfen', 'lütfen yeni modeli ekle', 'yeni modeli ekler misin', 'yeni modeli bağla',
    'en yeni modeli ekle', 'can you add the new model', 'connect the new model', 'add the latest model', 'bana yeni modeli ekler misin', 'would you please add the newest model'])
    expect.soft(requestedModel(words), words).toEqual({});
  expect.soft(requestedModel('yeni claude modelini ekle')).toEqual(claude);
  expect.soft(requestedModel('connect the new Codex model')).toEqual(codex);
  for (const words of ['GPT-6.2-Sol modelini ekle', 'GPT-6.2-Sol bağla', 'add gpt-6.2-sol please', "SOL 6.2'Yİ EKLE", "Sol 6.2'yi ekle", 'add gpt-6.2-sol', 'add 6.2 Sol'])
    expect.soft(requestedModel(words), words).toEqual({ ...codex, nativeId: 'gpt-6.2-sol' });
  for (const words of ['opus 5.6 modelini ekle', 'opus 5.6 ekle', 'connect Claude Opus 5.6'])
    expect.soft(requestedModel(words), words).toEqual({ ...claude, nativeId: 'claude-opus-5-6' });
  for (const words of ['add GPT-6.20-Sol', 'Opus 5.60 ekle', 'add sol 6.2.1', "Luna 6.1'i ekle"])
    expect.soft(requestedModel(words), words).toBe('unknown');
  for (const words of ['add sol 6.2 or opus 5.6', 'Claude Sol 6.2 ekle', 'add GPT-6.2', 'opus ekle', 'add the new Cursor model', 'add sol 6.2 or 6.1', 'add GPT-6.2-Sol-mini', 'add sol 6.2 to Cursor'])
    expect.soft(requestedModel(words), words).toBe('ambiguous');
  for (const words of ['yeni modeli ekleme', 'do not add the new model'])
    expect.soft(requestedModel(words), words).toBe('ignore');
});

it('excludes an unbound inactive worker and rechecks a changed login directory alone', async () => {
  const f = subscription(), [offer] = await f.model.newer!();
  f.profiles[0]!.adapter.definition.configDir = '/another';
  await expect(offer!.login()).rejects.toMatchObject({ code: 'MODEL_ACTIVATION_REVISION_CONFLICT' });
  f.profiles[0]!.adapter.definition.configDir = f.cli.configDir;
  f.target.activation = { state: 'inactive' };
  f.channel.models.push(f.target);
  expect(await f.model.newer!()).toEqual([]);
  expect(f.writes).toEqual([]);
});

it('offers only newer packaged siblings on the same scoped subscription and rechecks a dismissal or deactivation', async () => {
  const f = subscription(), read = () => f.model.newer!();
  const [offer] = await read();
  expect(offer?.nativeId).toBe('gpt-6.2-sol');
  expect(await f.model.newer!(undefined, { channelId: 'claude-cli-subscription' })).toEqual([]);
  const source = f.channel.models[0]!;
  source.model.version++; expect(await read()).toEqual([]); source.model.version--;
  f.channel.activation.state = 'inactive'; expect(await read()).toEqual([]); f.channel.activation.state = 'active';
  const older = subscription('codex-cli-subscription', 'gpt-6-sol');
  expect((await older.model.newer!())[0]?.nativeId).toBe('gpt-6.2-sol');
  expect((await older.model.newer!(undefined, { nativeId: 'gpt-6.1-sol' }))[0]?.nativeId).toBe('gpt-6.1-sol');
  f.bind(); expect((await read()).map(row => row.nativeId)).toEqual(['gpt-6.2-sol']);
  await expect(offer!.login()).rejects.toMatchObject({ code: 'MODEL_ACTIVATION_REVISION_CONFLICT' });
  f.target.model.id = 'different'; expect(await read()).toEqual([]); f.target.model.id = f.target.modelId;
  const [bound] = await read(); expect(await bound!.login()).toEqual(f.cli);
  f.target.activation = { state: 'inactive' };
  expect(await read()).toEqual([]);
  await expect(bound!.login()).rejects.toBeDefined(); expect(f.writes).toEqual([]);
  f.target.activation = null; f.target.chatState = 'inactive'; expect(await read()).toEqual([]);
  f.target.chatState = 'active'; f.target.model.lifecycle.state = 'retired'; expect(await read()).toEqual([]);
  f.target.model.lifecycle.state = 'active'; f.profiles[1]!.adapter.definition.configDir = '/other'; expect(await read()).toEqual([]);
  f.profiles[1]!.adapter.definition.configDir = f.cli.configDir; f.profiles[0]!.scopeId = 'other'; expect(await read()).toEqual([]);
  f.profiles[0]!.scopeId = 'scope'; f.channel.access = 'denied'; expect(await read()).toEqual([]);
  expect(await subscription('openai-api').model.newer!()).toEqual([]);
  expect(await subscription('codex-cli-subscription', 'gpt-6.2-sol').model.newer!()).toEqual([]);
  expect(await subscription('codex-cli-subscription', 'gpt-6-luna').model.newer!()).toEqual([]);
  expect((await subscription('claude-cli-subscription', 'claude-opus-5-5').model.newer!()).map(row => row.nativeId)).toEqual(['claude-opus-5-6']);
});

it('shows the same suggestion at startup and first in /models, asks before connecting and remembers not now', async () => {
  let reads = 0;
  const ready = Promise.withResolvers<void>(), f = subscription();
  const model = { ...f.model, provider: f.provider, newer: (signal?: AbortSignal) => { reads++; return f.model.newer!(signal); } };
  const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, streamTurn, panels: { ports: { model }, labels: terminalPanelLabels('tr') },
    opening: { ready: ready.promise, notices: async () => [], wait: 'waiting' } }, 120);
  mounted.push(view.instance);
  await until(() => view.stdout.frame.includes('BANNER'), 'first frame');
  await settle(50);
  expect(reads).toBe(0);
  ready.resolve();
  await until(() => view.stdout.frame.includes('GPT-6.2-Sol'), 'opening notice');
  await settle(80); view.stdin.write('/models\r');
  await until(() => view.stdout.frame.includes('Yeni model ·'), 'model list');
  expect(view.stdout.frame).toMatch(/> +Yeni model · GPT-6.2-Sol ekle/u);
  await settle(80); view.stdin.write(ENTER);
  await until(() => view.stdout.frame.includes('Şimdi değil'), 'question');
  expect(f.writes).toEqual([]);
  await settle(120); view.stdin.write('n'); await settle(150);
  expect(f.writes).toEqual([]); expect(await f.model.newer!()).toEqual([]);
  expect((await f.model.newer!(undefined, {}))[0]?.nativeId).toBe('gpt-6.2-sol');
  expect(reads).toBe(1);
  expect(view.stdout.frame).not.toContain('Yeni model · GPT-6.2-Sol ekle');
});

it.each([['yeni modeli ekle', false], ["Sol 6.2'yi ekle", true]] as const)('opens the guarded question for %s and reuses just the selected login', async (words, multiple) => {
  const f = subscription(), { provider, writes: commands } = f, offer = (await f.model.newer!())[0]!;
  if (multiple) f.addLogin('gpt-6-astra');
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('tr') },
    panels: { ports: { provider, model: { ...f.model, provider, inspect: async () => MODELS } }, labels: terminalPanelLabels('tr') },
    async *streamTurn() {
      yield { kind: 'person-step', callId: 'add', named: true, step: { operation: 'provider.connect', connection: 'new-model' } };
      yield { kind: 'text', text: 'Checking' }; yield { kind: 'done', finish: 'stop' };
    } }, 120);
  mounted.push(view.instance);
  await settle(100); view.stdin.write("Luna 6.1'i ekle\r");
  await until(() => view.stdout.frame.includes('bu modeli henüz tanımıyor'), 'unknown model');
  expect(commands).toEqual([]);
  if (multiple) {
    await settle(80); view.stdin.write('can you add the new model\r');
    await until(() => view.stdout.frame.includes('Tek bir model adı'), 'ambiguous suggestions');
    expect(view.stdout.frame).not.toContain('Şimdi değil');
  }
  await settle(80); view.stdin.write(words + '\r');
  await until(() => view.stdout.frame.includes('Şimdi değil'), 'selected model');
  expect(commands).toEqual([]);
  expect(view.stdout.frame).toContain('gpt-6.1-sol');
  await settle(100); view.stdin.write('\u001b');
  await until(() => !view.stdout.frame.includes('Şimdi değil'), 'dismissed');
  expect((await f.model.newer!()).map(row => row.nativeId)).toEqual(multiple ? ['gpt-6.3-astra'] : []);
  await settle(100); view.stdin.write(words + '\r');
  await until(() => view.stdout.frame.includes('Şimdi değil'), 'explicit request after Esc');
  expect(commands).toEqual([]);
  await settle(100); view.stdin.write('y');
  await until(() => commands.length > 0, 'governed connect');
  expect(commands).toEqual([expect.objectContaining({ model: { nativeId: 'gpt-6.2-sol' }, connection: f.channel.channelId, cli: f.cli })]);
  await until(() => view.stdout.frame.includes('sizden başka'), 'delegated use remains a separate choice');
  f.bind(); f.target.activation = { state: 'active' };
  expect((await f.model.newer!()).map(row => row.nativeId)).toEqual(multiple ? ['gpt-6.3-astra'] : []);
  expect(await offer.login(true)).toEqual(f.cli);
  f.target.activation.state = 'inactive';
  await expect(offer.login(true)).rejects.toBeDefined();
});
