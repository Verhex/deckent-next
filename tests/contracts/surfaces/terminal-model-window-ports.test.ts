import { modelPanelSource } from '#surfaces/core/cli-terminal/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { t } from '#platform/index.js';
import type { BudgetPanelPort, ConfigPanelOutcome, ModelPanelChoice, ModelPanelSource, ModelPanelView } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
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
