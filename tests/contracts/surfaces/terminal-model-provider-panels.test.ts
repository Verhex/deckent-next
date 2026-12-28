import { PassThrough, Writable } from 'node:stream';
import { createElement, type ReactElement } from 'react';
import { render } from 'ink';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelConnectResult } from '#domain/index.js';
import { ErrorRegistry, t } from '#platform/index.js';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { cells, resolveRenderGlyphs, RenderGlyphsContext } from '#surfaces/core/terminal-render-ink/index.js';
import { CardCopyContext, DECISION_ARM_DEFAULT, DECISION_DRAWN_MS, DECISION_REPEAT_MS, DecisionArmLabelsContext, PointerContext, WindowStackProvider, type PointerEvent } from '#surfaces/core/terminal-window/index.js';
import { streamCardCopy } from '#surfaces/core/terminal-host/index.js';
import { cardCopyLabels, decisionArmLabels } from '#surfaces/core/cli-human/index.js';
import { EntryWindow, QuestionWindow, type BudgetPanelPort, type BudgetPanelView, type ConfigPanelOutcome, type ModelPanelChoice, type ModelPanelPort, type ModelPanelView, type PanelNotice,
  type ProviderConnectRequest, type ProviderPanelPort, type ProviderPanelView } from '#surfaces/core/terminal-panels/index.js';
import { SettingsPanel, ProviderPanel, modelPanelTree, providerPanelTree, providerPanelPort, type ProviderWindowPort } from '#surfaces/core/terminal-provider/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { mountWorkline, settle as settleWorkline, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// T4-A (owner 2026-10-07/08): `/model` picks this session's model (exact catalog references; models that cannot be used are listed with their reason
// and never chosen; "also make default" goes through the governed /config writer or is locked with its reason) and `/provider` connects a kind
// (masked key, free check, typed result, key only to the port). The key is a canary: it may reach only the port's `connect` call.
const CANARY = 'sk-canary-T4-6f1d2e9c0b7a';
class Screen extends Writable {
  frame = ''; all = '';
  readonly isTTY = true;
  constructor(readonly columns: number, readonly rows: number) { super(); }
  // G2-3: a decision window turns bracketed paste on and off around its frames; that mode switch is not a frame.
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString('utf8'); if (/^(?:\u001b\[\?2004[hl])+$/u.test(text)) { done(); return; } this.frame = text; this.all += this.frame; done(); } // eslint-disable-line no-control-regex
}
const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
const ESC = '\u001B', DOWN = '\u001B[B', ENTER = '\r';
/** G2-3: a panel question is a decision window — it counts keys once its key hints show after the quiet arming period (arming.ts). */
/**
 * One Enter on a list row, never a repeat (Astra 3140: a second Enter could act on the level the first one opened). Hosted CI 2026-11-15
 * (run 43689872264, three attempts) lost such an Enter when it was sent the moment the list's first rows were drawn; the cause is not
 * established (a key written in the same tick as a list's first frame is NOT lost: measured). The provider list keeps loading after its
 * first frame (budget, cache and custody rows), so: wait until the window shows `ready` and has stopped changing, press once, then only
 * observe. A timeout reports the screen, so the next red says what was on it.
 */
async function enterWhenStill(ui: { frame(): string; press(keys: string, ms?: number): Promise<void> }, ready: string, shows: () => boolean, label: string, samples = 400) {
  let still = 0;
  for (let sample = 0, last = ''; sample < samples && still < 8; sample++) { await settle(25); const now = ui.frame(); still = now === last && now.includes(ready) ? still + 1 : 0; last = now; }
  // Bounded (Astra 3142): a level that never shows `ready`, or never stops changing, ends here with no key sent.
  if (still < 8) throw new Error(`no Enter sent for ${label}: "${ready}" not shown and still; screen:\n${ui.frame().slice(-1800)}`);
  await ui.press(ENTER);
  for (let waited = 0; waited < 500 && !shows(); waited++) await settle(10);
  if (!shows()) throw new Error(`timed out waiting for ${label}; screen:\n${ui.frame().slice(-1800)}`);
}
it('enterWhenStill sends no key when its level never shows or never settles, and one key when it does', async () => {
  const sent: string[] = [], press = async (keys: string) => { sent.push(keys); };
  await expect(enterWhenStill({ frame: () => 'Loading', press }, 'READY', () => false, 'never ready', 12)).rejects.toThrow(/no Enter sent for never ready[\s\S]*Loading/u);
  let tick = 0;
  await expect(enterWhenStill({ frame: () => `READY ${tick++}`, press }, 'READY', () => false, 'never still', 12)).rejects.toThrow(/no Enter sent for never still/u);
  expect(sent).toEqual([]);
  let opened = false;
  await enterWhenStill({ frame: () => 'READY', press: async keys => { sent.push(keys); opened = true; } }, 'READY', () => opened, 'opens');
  expect(sent).toEqual([ENTER]);
});
/** A late redraw after the clock moved would rightly restart the reading time, so a slow host settles first. */
async function stillFrame(frame: () => string) {
  for (let still = 0, last = frame(), sample = 0; still < 4 && sample < 200; sample++) { await settle(25); const now = frame(); still = now === last ? still + 1 : 0; last = now; }
}
async function armed(frame: () => string, hint: string) {
  await settle(Math.max(DECISION_ARM_DEFAULT, DECISION_REPEAT_MS) + 80); // armed, and a separate press after an earlier yes
  for (let tries = 0; tries < 50 && !frame().includes(hint); tries++) await settle(20);
  expect(frame()).toContain(hint);
}
/** Owner 108: the armed hint row of a list's scope step and of a confirm list (the scope hint also ends in "Enter confirm"). */
const SCOPE_KEYS = 'choose scope', CONFIRM_KEYS = '↑↓ choose · Enter confirm', CONFIRM_KEYS_TR = '↑↓ seç · Enter onayla';
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });
function splitKeys(keys: string): string[] {
  const out: string[] = [];
  for (let index = 0; index < keys.length; index++) {
    if (keys[index] === ESC && keys[index + 1] === '[') { const end = keys.slice(index + 2).search(/[A-Z~]/u); out.push(keys.slice(index, index + 3 + end)); index += 2 + end; }
    else out.push(keys[index]!);
  }
  return out;
}
/** alpha.59 L3: the texts a card sent with Ctrl+Y (OSC 52 requests in the output, decoded). */
// eslint-disable-next-line no-control-regex -- the OSC 52 clipboard request is a control sequence.
const clipboardTexts = (output: string) => [...output.matchAll(/\u001b\]52;c;([A-Za-z0-9+/=]*)\u0007/gu)].map(match => Buffer.from(match[1]!, 'base64').toString('utf8'));
/** `copy`: the cards take Ctrl+Y through the host's clipboard writer on this screen (as the Workline, a CLI card and onboarding provide it)
 * and a full window's left-button pointer (`pointer` sends one event). */
function mount(node: ReactElement, columns = 100, rows = 40, ascii = false, copy = false) {
  const stdout = new Screen(columns, rows);
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const listeners = new Set<(event: PointerEvent) => void>();
  const pointerSource = { pointer: { subscribe: (listener: (event: PointerEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } }, copy: () => undefined };
  const stack = createElement(DecisionArmLabelsContext.Provider, { value: decisionArmLabels('en') }, createElement(PointerContext.Provider, { value: copy ? pointerSource : null }, createElement(WindowStackProvider, null, node)));
  const tree = createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'),
    children: createElement(RenderGlyphsContext.Provider, { value: resolveRenderGlyphs(ascii) }, copy ? createElement(CardCopyContext.Provider, { value: streamCardCopy(stdout, cardCopyLabels('en'), {}) }, stack) : stack) });
  mounted.push(render(tree, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false }));
  return { frame: () => stdout.frame, all: () => stdout.all,
    pointer: async (kind: PointerEvent['kind'], column: number, row: number) => { for (const listener of listeners) listener({ kind, column, row }); await settle(30); }, press: async (keys: string, ms?: number) => { for (const key of splitKeys(keys)) {
      // A deliberate Enter follows the rendered selection. Raw input tests keep their original timing.
      if (key === ENTER) await settle(DECISION_DRAWN_MS + 40);
      stdin.write(key); await settle(10);
    } await settle(ms); },
    /** One stdin chunk, as a terminal sends a modified or coalesced key. */
    raw: async (keys: string, ms?: number) => { stdin.write(keys); await settle(ms); } };
}
type Calls = { notices: PanelNotice[]; errors: unknown[]; closed: number; approvals: string[] };
function panel(kind: 'model' | 'provider', ports: Parameters<typeof SettingsPanel>[0]['ports'], locale: 'en' | 'tr' = 'en') {
  const calls: Calls = { notices: [], errors: [], closed: 0, approvals: [] };
  const element = createElement(SettingsPanel, { kind, ports, labels: terminalPanelLabels(locale), push: notices => { calls.notices.push(...notices); },
    onError: error => { calls.errors.push(error); }, errorText: error => `ERR:${String((error as { code?: unknown })?.code)}`,
    openApproval: id => { calls.approvals.push(id); }, onClose: () => { calls.closed++; } });
  return { element, calls };
}

const ref = (modelId: string, providerId = 'local-openai') => ({ providerId, providerVersion: 1, modelId, modelVersion: 1 });
const MODELS: ModelPanelView = { title: 'Models · scope', notes: [], defaultBlocked: null, choices: [
  { reference: ref('chat'), label: 'chat', detail: 'ready', group: 'local-openai', blocked: null, configured: true, exact: 'EXACT-chat', command: null },
  { reference: ref('coder'), label: 'coder', detail: 'cannot be chosen now', group: 'local-openai', exact: 'EXACT-coder', command: 'deckent models activate --model coder',
    blocked: 'NOT-ACTIVE deckent models activate --scope scope', configured: false },
  { reference: ref('fast'), label: 'fast', detail: 'ready', group: 'local-openai', blocked: null, configured: false, exact: 'EXACT-fast', command: null }] };
function modelPort(view: ModelPanelView, makeDefault?: (choice: ModelPanelChoice) => Promise<ConfigPanelOutcome>) {
  const pins: string[] = [];
  let pinned: ModelPanelChoice['reference'] | null = null;
  const port: ModelPanelPort = { inspect: async () => view, pinned: () => pinned, pin: choice => { pins.push(choice.reference.modelId); pinned = choice.reference; },
    ...(makeDefault ? { makeDefault } : {}) };
  return { port, pins };
}

describe('/model window', () => {
  it('lists exact models; a blocked one shows its reason and Enter does nothing; a ready one asks the scope and pins this session', async () => {
    const { port, pins } = modelPort(MODELS);
    const { element, calls } = panel('model', { model: port });
    const view = mount(element, 60, 40, true);
    await settle(80);
    for (const line of view.frame().split('\n')) expect(cells(line)).toBeLessThanOrEqual(60);
    expect(view.frame()).toContain('chat (local-openai) · default');
    await view.press(DOWN);
    expect(view.frame()).toMatch(/x coder/u); expect(view.frame()).toContain('NOT-ACTIVE');
    // The exact reference and the fixing command are shown only for the focused row (dimmed), never in the row itself.
    expect(view.frame()).toContain('EXACT-coder'); expect(view.frame()).toContain('deckent models activate --model coder'); expect(view.frame()).not.toContain('EXACT-chat');
    await view.press(ENTER);
    expect(pins).toEqual([]); expect(calls.closed).toBe(0);
    await view.press(`${DOWN}${ENTER}`);
    // The scope step: this session, or (locked here: no governed default write is bound) also the default.
    expect(view.frame()).toContain('This session only (from the next turn)');
    expect(view.frame()).toContain('This session, and make it my default');
    // Owner 108: the scope step is a decision window. Typed text and its Enter pin nothing; the next Enter confirms.
    await armed(view.frame, SCOPE_KEYS);
    await view.press('x'); expect(view.frame()).toContain('Text typed here');
    await view.press(ENTER); expect(pins).toEqual([]); expect(calls.closed).toBe(0); expect(view.frame()).toContain('Nothing was chosen.');
    await view.press(ENTER);
    expect(pins).toEqual(['fast']); expect(calls.closed).toBe(1);
    expect(calls.notices.map(notice => notice.text)).toEqual([expect.stringContaining('This session uses fast (local-openai) from the next turn')]);
    // A63-K9: one stdin read carries filter text and Enter; it must open the current model's scope once.
    const rapid = modelPort(MODELS), next = panel('model', { model: rapid.port }), coalesced = mount(next.element, 100, 40);
    await settle(80); await coalesced.raw('fast\r', 60);
    expect(coalesced.frame()).toContain('This session only (from the next turn)');
    expect(rapid.pins).toEqual([]); await armed(coalesced.frame, SCOPE_KEYS); await coalesced.press(ENTER);
    expect(rapid.pins).toEqual(['fast']); expect(next.calls.closed).toBe(1);
  });

  it('BeUser alpha.56.1 (3t): with no model to pick, the first row connects one through the same /provider flow; without that flow the row is absent', async () => {
    const empty: ModelPanelView = { title: 'Models · scope', notes: ['NO-MODEL-NOTE'], defaultBlocked: null, choices: [] };
    const { port } = modelPort(empty);
    const { element } = panel('model', { model: { ...port, provider: providerPort().port } });
    const view = mount(element, 80, 40, true);
    await settle(80);
    expect(view.frame()).toMatch(/>\s+Connect a model…/u);
    await view.press(ENTER, 80);
    expect(view.frame()).toContain(terminalPanelLabels('en').provider.title);
    const bare = mount(panel('model', { model: modelPort(empty).port }).element, 80, 40, true);
    await settle(80);
    expect(bare.frame()).not.toContain('Connect a model');
  });

  it('"also make default" is locked with its reason when the host binds no default write', () => {
    const labels = terminalPanelLabels('en').model;
    const tree = modelPanelTree({ ...MODELS, defaultBlocked: 'DECISION-PENDING' }, null, labels, 'T', false);
    expect(tree.scopes).toEqual([{ id: 'session', label: labels.session }, { id: 'default', label: labels.sessionAndDefault, blocked: { reason: 'DECISION-PENDING' } }]);
    // Walk A4: a model with actions labels its chat row, so it is not mistaken for the Brain choice next to it.
    const withActions = modelPanelTree({ ...MODELS, choices: MODELS.choices.map(choice => ({ ...choice, blocked: null, fixes: [{ id: 'brain-global', label: 'BRAIN' }] })) }, null, labels, 'T', false);
    expect(withActions.items.flatMap(item => item.children ?? [])[0]!.label).toBe('Use as chat model (this session, or also as your default)');
    // R2d: an offered default comes first while no model is chosen; once one is (a configured choice), this session comes first again.
    expect(modelPanelTree({ ...MODELS, choices: MODELS.choices.map(choice => ({ ...choice, configured: false })) }, null, labels, 'T', true).scopes.map(scope => scope.id)).toEqual(['default', 'session']);
    expect(modelPanelTree(MODELS, null, labels, 'T', true).scopes.map(scope => scope.id)).toEqual(['session', 'default']);
    expect(modelPanelTree(MODELS, ref('fast'), labels, 'T', true).items.map(item => item.label)).toEqual(['chat (local-openai) · default', 'coder (local-openai)', 'fast (local-openai) · this session']);
    // J1: the chosen Brain model carries its mark on the row itself (the detail line is not part of the list row).
    expect(modelPanelTree({ ...MODELS, choices: MODELS.choices.map((choice, index) => index === 1 ? { ...choice, brain: true } : choice) }, null, labels, 'T', true).items[1]!.label).toBe('coder (local-openai) · plans /do work (Brain model)');
    // More than one provider: one section per provider.
    const two = modelPanelTree({ ...MODELS, choices: [...MODELS.choices, { ...MODELS.choices[0]!, reference: ref('chat', 'anthropic'), group: 'anthropic' }] }, null, labels, 'T', true);
    expect(two.items.map(item => [item.label, item.children?.length])).toEqual([['local-openai', 3], ['anthropic', 1]]);
  });

  it('session and default: the pin comes first, the default goes through the governed writer; a held write opens its approval', async () => {
    const written: string[] = [];
    const { port, pins } = modelPort(MODELS, async choice => { written.push(choice.reference.modelId);
      return { status: 'approval-pending', lines: ['Setting held for approval'], approvalId: 'approval-7' }; });
    const { element, calls } = panel('model', { model: port });
    const view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${ENTER}`);
    expect(pins).toEqual([]); await armed(view.frame, SCOPE_KEYS);
    await view.press(`${DOWN}${ENTER}`, 80);
    expect(pins).toEqual(['fast']); expect(written).toEqual(['fast']);
    expect(calls.approvals).toEqual(['approval-7']); expect(calls.closed).toBe(1);
    expect(calls.notices.map(notice => notice.level)).toEqual(['info', 'warning']);
  });

  it('T4-B: a project model that keeps winning — the same window offers remove / align / keep; each answer goes through the governed port', async () => {
    for (const [keys, expected, outcome] of [[ENTER, 'remove', 'applied'], [`${DOWN}${ENTER}`, 'align', 'approval-pending'], [`${DOWN}${DOWN}${ENTER}`, null, null]] as const) {
      const asked: string[] = [];
      const { port } = modelPort(MODELS, async () => ({ status: 'applied', lines: ['Default saved'], approvalId: null, shadow: { projectModel: 'team-model' } }));
      const shadowPort = { ...port, resolveShadow: async (_choice: ModelPanelChoice, action: 'remove' | 'align') => { asked.push(action);
        return outcome === 'applied' ? { status: 'applied' as const, lines: ['PROJECT-MODEL-REMOVED'], approvalId: null }
          : { status: 'approval-pending' as const, lines: ['held'], approvalId: 'approval-9' }; } };
      const { element, calls } = panel('model', { model: shadowPort });
      const view = mount(element, 100, 40);
      await settle(80);
      await view.press(`${DOWN}${DOWN}${ENTER}`);
      // The Enter that answers the scope step, pressed twice, never answers the list that follows it: that list arms anew.
      await armed(view.frame, SCOPE_KEYS); await view.press(`${DOWN}${ENTER}${ENTER}`, 80);
      expect(view.frame()).toContain('This project names its own model (team-model); it wins over your default here.');
      expect(view.frame()).toContain("Remove the project's model (your default applies)"); expect(view.frame()).toContain("Make the project's model this one too");
      expect(asked).toEqual([]); await armed(view.frame, CONFIRM_KEYS);
      await view.press(keys, 80);
      expect(asked).toEqual(expected ? [expected] : []);
      expect(calls.closed).toBe(1);
      // One summary line for the answer (after the pin's own), and the approval card when the write is held.
      expect(calls.notices.at(-1)!.text).toBe(expected === 'remove' ? 'PROJECT-MODEL-REMOVED' : expected === 'align' ? 'held' : 'Default saved');
      expect(calls.approvals).toEqual(expected === 'align' ? ['approval-9'] : []);
    }
  });
});

const KINDS: ProviderPanelView = { title: 'Providers', notes: [], kinds: [
  { id: 'anthropic-api', label: 'Anthropic API', detail: 'not connected', blocked: null, keyName: 'DECKENT_ANTHROPIC_KEY', keyStored: false, endpointEditable: false,
    endpointDefault: 'https://api.anthropic.com', keyRequired: true, endpointChoices: [], models: [], modelBlocked: null },
  { id: 'local-openai', label: 'Local server', detail: 'key DECKENT_LOCAL_ENDPOINT_KEY stored · 1 model profile(s) use it', blocked: null, keyName: 'DECKENT_LOCAL_ENDPOINT_KEY',
    keyStored: true, endpointEditable: true, endpointDefault: null, keyRequired: false,
    endpointChoices: [{ id: 'vllm', label: 'vLLM on this machine', url: 'http://127.0.0.1:8000' }, { id: 'ollama', label: 'Ollama on this machine', url: 'http://127.0.0.1:11434' }],
    models: [], modelBlocked: null },
  { id: 'chatgpt-login', label: 'ChatGPT sign-in', detail: '', blocked: 'Not available yet.', keyName: null, keyStored: false, endpointEditable: false,
    endpointDefault: null, keyRequired: false, endpointChoices: [], models: [], modelBlocked: null },
  // T4-B: a vendor row with its seed models, key stored; DeepSeek's key is not stored yet, so its model action is locked with the reason.
  { id: 'openai-api', label: 'OpenAI API', detail: 'key DECKENT_OPENAI_KEY stored', blocked: null, keyName: 'DECKENT_OPENAI_KEY', keyStored: true, endpointEditable: false,
    endpointDefault: 'https://api.openai.com/v1', keyRequired: true, endpointChoices: [], modelBlocked: null,
    models: [{ id: 'seed:gpt-6-luna', label: 'GPT-6 Luna', detail: 'gpt-6-luna' }, { id: 'seed:gpt-6.1-sol', label: 'GPT-6.1 Sol', detail: 'gpt-6.1-sol' }] },
  { id: 'deepseek-api', label: 'DeepSeek API', detail: 'not connected', blocked: null, keyName: 'DECKENT_DEEPSEEK_KEY', keyStored: false, endpointEditable: false,
    endpointDefault: 'https://api.deepseek.com', keyRequired: true, endpointChoices: [], modelBlocked: 'Store its key first (Connect).',
    models: [{ id: 'seed:deepseek-flash', label: 'DeepSeek V4.1 Flash', detail: 'deepseek-flash' }] }] };
function providerPort(outcome: { stored: boolean; check: string } = { stored: true, check: 'The provider accepted the key.' }, pending = false) {
  const requests: ProviderConnectRequest[] = [], removed: string[] = [], models: unknown[] = [];
  const port: ProviderPanelPort = {
    inspect: async () => KINDS,
    endpoint: (_kind, text) => text.startsWith('http://10.') ? { ok: false as const, reason: t('tui.provider.endpoint.insecureRemote', {}, 'en') }
      : { ok: true as const, base: text.trim().replace(/\/v1\/?$/u, ''), check: `${text.trim().replace(/\/v1\/?$/u, '')}/v1/models` },
    connect: async request => { requests.push(request); return { stored: outcome.stored, title: outcome.stored ? 'Connected: X' : 'Not connected: X',
      lines: [{ label: 'Check', text: outcome.check }, { label: 'Key', text: outcome.stored ? 'stored as DECKENT_ANTHROPIC_KEY' : 'not stored.' }] }; },
    disconnect: async kind => { removed.push(kind); return [`removed ${kind}`]; },
    transparency: [{ label: 'Storage', text: 'TRANSPARENCY-NOTE same OS user can read it' }],
    keyName: kind => KINDS.kinds.find(item => item.id === kind)?.keyName ?? null,
    connectModel: async request => { models.push(request); return pending
      ? { connected: false, title: 'Waiting for approval: gpt-6-luna', lines: [{ label: 'Model', text: 'OpenAI API · gpt-6-luna' }], summary: 'gpt-6-luna waits for your approval', approvalId: 'approval-7' }
      : { connected: true, title: 'Model connected: gpt-6-luna', lines: [{ label: 'Model', text: 'OpenAI API · gpt-6-luna' }, { label: 'Spending', text: 'not metered yet', tone: 'warning' }],
        summary: 'gpt-6-luna is connected; choose it with /model.', approvalId: null }; },
  };
  return { port, requests, removed, models };
}

describe('/provider entry visibility', () => {
  it('requires the new masked value to be drawn before a separate Enter can connect', async () => {
    const { port, requests } = providerPort();
    const view = mount(panel('provider', { provider: port }).element);
    await settle(80);
    await view.raw('Anthropic\r', 60);
    await view.press(ENTER, 250);
    expect(view.frame()).toContain('Anthropic API · API key');
    let now = Math.ceil(performance.now()); // whole milliseconds: a fractional start can round 149 + 1 below 150
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      await view.raw(`\u001b[200~${CANARY}\u001b[201~\r`);
      expect(requests).toEqual([]);
      expect(view.frame()).toContain('•'.repeat(CANARY.length));
      await stillFrame(view.frame);
      now += 149; await view.raw(ENTER);
      expect(requests).toEqual([]);
      await stillFrame(view.frame);
      now += 1; await view.raw(ENTER);
      await vi.waitFor(() => { expect(requests).toHaveLength(1); }, { timeout: 5_000, interval: 20 });
      expect(requests).toEqual([{ kind: 'anthropic-api', endpoint: null, key: CANARY }]);
      expect(view.all()).not.toContain(CANARY);
    } finally { clock.mockRestore(); }
  });

  it('keeps Esc available when a small terminal hides the entry', async () => {
    let cancelled = 0;
    const view = mount(createElement(EntryWindow, { title: 'Key', hints: 'Enter', position: '{to}', onSubmit: () => null, onCancel: () => { cancelled++; } }), 40, 4);
    await settle(80);
    expect(view.frame()).toContain('Esc');
    await view.raw(ESC, 100);
    expect(cancelled).toBe(1);
  });
});

describe('/provider window', () => {
  it('lists the kinds with state and key names only; ChatGPT sign-in is shown locked with its reason', async () => {
    const tree = providerPanelTree(KINDS, terminalPanelLabels('en').provider);
    expect(tree.items.map(item => [item.id, item.blocked?.reason ?? null, item.children?.map(child => child.id) ?? null])).toEqual([
      ['anthropic-api', null, ['connect']], ['local-openai', null, ['connect', 'disconnect']], ['chatgpt-login', 'Not available yet.', null],
      ['openai-api', null, ['connect', 'disconnect']], ['deepseek-api', null, ['connect']]]);
    // T4-B: where the host binds models.connect, a kind that lists models offers "connect a model" (locked with its reason until the key is stored).
    const withModels = providerPanelTree(KINDS, terminalPanelLabels('en').provider, true);
    expect(withModels.items.slice(3).map(item => item.children?.map(child => [child.id, child.blocked?.reason ?? null]))).toEqual([
      [['connect', null], ['model', null], ['disconnect', null]], [['connect', null], ['model', 'Store its key first (Connect).']]]);
    // FIX8b: an open ChatGPT row offers only the sign-in window, never a key entry or a catalog pick.
    const open = { ...KINDS, kinds: KINDS.kinds.map(kind => kind.id === 'chatgpt-login' ? { ...kind, blocked: null } : kind) };
    expect(providerPanelTree(open, terminalPanelLabels('en').provider, true, 'chatgpt-login').items[2]!.children).toEqual([{ id: 'connect', label: 'Continue with ChatGPT' }]);
    const { port } = providerPort();
    const { element } = panel('provider', { provider: port }, 'tr');
    const view = mount(element, 80, 40, true);
    await settle(80);
    expect(view.frame()).toContain('Anthropic API'); expect(view.frame()).toContain('DECKENT_LOCAL_ENDPOINT_KEY');
    for (const line of view.frame().split('\n')) expect(cells(line)).toBeLessThanOrEqual(80);
    // BeUser r-rest 3: with a budget action offered, the window still opens on the first connection row; the budget row comes after the connections.
    const budget: BudgetPanelPort = { inspect: async () => ({ action: 'create', current: null, note: null, frozen: false, presets: [5], min: 1, max: 100, step: 1, start: 5 }), apply: async () => ({ ok: true, line: '' }) };
    const priced = mount(panel('provider', { provider: { ...port, budget } }).element, 100, 40);
    await settle(80);
    const rows = priced.frame().split('\n');
    expect(rows.find(line => /│ ?>/u.test(line))).toContain('Anthropic API');
    expect(rows.findIndex(line => line.includes('Create budget'))).toBeGreaterThan(rows.findIndex(line => line.includes('DeepSeek API')));
  });

  it('connect: the key is typed masked under the transparency note, goes only to the port, and the typed result is shown; the key is never drawn or pushed', async () => {
    const { port, requests } = providerPort();
    const { element, calls } = panel('provider', { provider: port });
    const view = mount(element, 100, 40, false, true);
    await settle(80);
    await view.raw('Anthropic\r', 60);
    await view.press(ENTER, 60);
    expect(view.frame()).toContain('Anthropic API · API key'); expect(view.frame()).toContain('TRANSPARENCY-NOTE');
    expect(view.frame()).toContain(t('tuicopy.card.hint', {}, 'en'));
    await view.press(ENTER, 40); // an empty required key is refused in place
    expect(view.frame()).toContain('This provider needs a key.'); expect(requests).toEqual([]);
    // Owner 2026-11-08 (F2-18): a key is typed or pasted; part typed, the rest as a bracketed paste, both land in the masked entry.
    await view.press(CANARY.slice(0, 3), 40); await view.raw(`\u001b[200~${CANARY.slice(3)}\u001b[201~`, 60);
    expect(view.frame()).toContain('•'.repeat(CANARY.length));
    // alpha.59 L3: Ctrl+Y copies the card as drawn (title, body) and never the typed key, which also stays in the entry untouched.
    await view.raw('\u0019', 60);
    const copies = clipboardTexts(view.all());
    expect(copies).toHaveLength(1); expect(copies[0]).toContain('Anthropic API · API key'); expect(copies[0]).toContain('TRANSPARENCY-NOTE'); expect(copies[0]).not.toContain(CANARY);
    expect(view.frame()).toContain('•'.repeat(CANARY.length));
    // The full window's left-drag over the card (from its first body row past its last) copies the drawn body the same way; the entry is not selectable.
    await view.pointer('press', 2, 2); await view.pointer('drag', 60, 30); await view.pointer('release', 99, 39);
    expect(clipboardTexts(view.all())).toHaveLength(2); expect(clipboardTexts(view.all())[1]).toContain('TRANSPARENCY-NOTE'); expect(clipboardTexts(view.all())[1]).not.toContain(CANARY);
    expect(view.frame()).toContain('•'.repeat(CANARY.length));
    await view.press(ENTER, 120);
    expect(requests).toEqual([{ kind: 'anthropic-api', endpoint: null, key: CANARY }]);
    expect(view.frame()).toContain('Connected: X'); expect(view.frame()).toContain('The provider accepted the key.');
    expect(view.all()).not.toContain(CANARY);
    expect(JSON.stringify(calls)).not.toContain(CANARY);
    // Owner 2026-10-08: slash output only in a window; the result leaves no scrollback line.
    expect(calls.notices).toEqual([]);
    await view.press(ENTER, 60);
    expect(view.frame()).toContain('Providers');
  });

  it('a local server: the address is chosen from the list; a new address is checked, previewed and only then used; nothing goes to scrollback', async () => {
    const { port, requests } = providerPort({ stored: false, check: 'The key was rejected: it is invalid or expired.' });
    const { element, calls } = panel('provider', { provider: port });
    const view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${ENTER}${ENTER}`, 60);
    expect(view.frame()).toContain('Local server · Address');
    expect(view.frame()).toContain('vLLM on this machine'); expect(view.frame()).toContain('A new address…');
    // A listed address goes straight to the key step.
    await view.press(ENTER, 60);
    expect(view.frame()).toContain('empty Enter: this server takes no key');
    await view.press(ENTER, 120);
    expect(requests).toEqual([{ kind: 'local-openai', endpoint: 'http://127.0.0.1:8000', key: null }]);
    expect(view.frame()).toContain('Not connected: X');
    await view.press(ENTER, 60);
    // The last row is the narrow typed exception: refused in place, then previewed before use.
    await view.press(`${ENTER}${ENTER}${DOWN}${DOWN}${ENTER}`, 60); // the list kept its place on the local server
    await view.press(`http://10.0.0.2:8000${ENTER}`, 60);
    expect(view.frame()).toContain('Plain http is allowed only for 127.0.0.1 / [::1]');
    for (let index = 0; index < 20; index++) await view.press('\u007f');
    await view.press(`http://127.0.0.1:9000/v1${ENTER}`, 60);
    expect(view.frame()).toContain('Use this address?'); expect(view.frame()).toContain('GET http://127.0.0.1:9000/v1/models');
    await armed(view.frame, 'y use it'); await view.press('n', 60);
    expect(view.frame()).toContain('http://127.0.0.1:9000/v1'); // back in the entry with the text kept
    await view.press(ENTER, 60); await armed(view.frame, 'y use it'); await view.press('y', 60); await view.press(ENTER, 120);
    expect(requests.at(-1)).toEqual({ kind: 'local-openai', endpoint: 'http://127.0.0.1:9000', key: null });
    expect(calls.notices).toEqual([]);
  });

  it('T4-B: connect a model — chosen from the kind\'s catalog list, connected through the port, its result in the window and one summary line on close', async () => {
    const { port, models } = providerPort();
    const { element, calls } = panel('provider', { provider: port });
    const view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60);
    expect(view.frame()).toContain('Connect a model (choose from its catalog)');
    await view.press(`${DOWN}${ENTER}`, 60);
    expect(view.frame()).toContain('OpenAI API · model to connect'); expect(view.frame()).toContain('GPT-6 Luna'); expect(view.frame()).toContain('gpt-6.1-sol');
    await view.press(ENTER, 120);
    expect(models).toEqual([{ kind: 'openai-api', endpoint: null, model: 'seed:gpt-6-luna' }]);
    expect(view.frame()).toContain('Model connected: gpt-6-luna'); expect(view.frame()).toContain('not metered yet');
    // Nothing reaches scrollback until the window closes; then exactly one system summary line.
    expect(calls.notices).toEqual([]);
    await view.press(ENTER, 60);
    expect(calls.notices).toEqual([{ level: 'info', text: 'gpt-6-luna is connected; choose it with /model.' }]);
    // BeUser re-walk (3t): a connected model ends the errand - the window closes in one step (no second Esc through the provider list).
    expect(calls.closed).toBe(1);
  });

  it('T4-B: a connection that waits for approval opens the approval card after its window closes', async () => {
    const { port } = providerPort(undefined, true);
    const { element, calls } = panel('provider', { provider: port });
    const view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}${DOWN}${ENTER}${ENTER}`, 120);
    expect(view.frame()).toContain('Waiting for approval: gpt-6-luna');
    await view.press(ENTER, 60);
    expect(calls.notices).toEqual([{ level: 'warning', text: 'gpt-6-luna waits for your approval' }]);
    expect(calls.approvals).toEqual(['approval-7']); expect(calls.closed).toBe(1);
  });

  it('OpenRouter offers seeded model binding without the next-slice note', async () => {
    const openrouter = { id: 'openrouter', label: 'OpenRouter', detail: 'key DECKENT_OPENROUTER_KEY stored · 0 model profile(s) use it', blocked: null,
      keyName: 'DECKENT_OPENROUTER_KEY', keyStored: true, endpointEditable: false, endpointDefault: 'https://openrouter.ai', keyRequired: true, endpointChoices: [], models: [{ id: 'seed:anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', detail: 'anthropic/claude-sonnet-5.5', blocked: null }],
      modelBlocked: null, pendingNote: null } as const;
    const view: ProviderPanelView = { title: 'Sağlayıcılar', notes: [], kinds: [openrouter] };
    expect(providerPanelTree(view, terminalPanelLabels('tr').provider, true).items[0]!.children!.map(child => child.id)).toEqual(['connect', 'model', 'disconnect']);
    const { port } = providerPort();
    const { element } = panel('provider', { provider: { ...port, inspect: async () => view } }, 'tr');
    const screen = mount(element, 120, 30);
    await settle(80);
    expect(screen.frame()).not.toContain('model bağlama bir sonraki dilimde gelecek');
    await screen.press(ENTER, 60);
    expect(screen.frame()).toContain('Model bağla (kataloğundan seç)');
  });

  it('disconnect asks first; y removes through the port, n keeps', async () => {
    const { port, removed } = providerPort();
    const { element, calls } = panel('provider', { provider: port });
    const view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${ENTER}${DOWN}${ENTER}`, 60);
    expect(view.frame()).toContain('Disconnect Local server and remove its stored key?');
    // G2-3: a y in the same moment the question opened is swallowed (the arming period), never a disconnect.
    await view.press('y', 60); expect(removed).toEqual([]);
    await armed(view.frame, 'press it again');
    await view.press('n', 60); expect(view.frame()).toContain('Text typed here'); expect(view.frame()).toContain('Disconnect Local server'); // Still text, not a decline.
    await view.press(ENTER, 60); expect(view.frame()).toContain('Disconnect Local server');
    await view.press('n', 60);
    expect(removed).toEqual([]);
    await view.press(`${ENTER}${DOWN}${ENTER}`, 60); // back on the same kind
    await armed(view.frame, 'y remove');
    // TERMINAL-UX: Ctrl+Y, Alt+y and a coalesced Ctrl+O y are not a typed y (nor a no): the question keeps waiting.
    for (const keys of ['\u0019', `${ESC}y`, '\u000fy']) { await view.raw(keys, 60); expect(removed).toEqual([]); }
    expect(view.frame()).toContain('Disconnect Local server and remove its stored key?');
    await settle(DECISION_ARM_DEFAULT + 80); await view.press('y', 60); expect(removed).toEqual([]);
    await view.press(DOWN, 60);
    await armed(view.frame, 'y remove'); await view.press('y', 100);
    expect(removed).toEqual(['local-openai']);
    // The answer is shown in the window, not in scrollback.
    expect(view.frame()).toContain('removed local-openai'); expect(calls.notices).toEqual([]);
  });
});

// TERMINAL-UX: every QuestionWindow caller (MCP trust on add and re-approve, MCP remove, workspace profile apply, provider disconnect and
// address preview) shares this key rule; only a single typed y/n answers, and only after the decision arming period (G2-3).
describe('QuestionWindow keys', () => {
  const question = (answers: (boolean | null)[], copy = false) => mount(createElement(QuestionWindow, { title: 'Trust files and pin these tools?', lines: [], hints: 'y/n',
    position: '', onAnswer: (answer: boolean | null) => { answers.push(answer); } }), 80, 20, false, copy);
  it('Ctrl+Y, Ctrl+N, Alt+y, a coalesced Ctrl+O y and pasted text answer nothing; one typed y answers yes once', async () => {
    const answers: (boolean | null)[] = [], view = question(answers, true); await armed(view.frame, 'y/n');
    // alpha.59 L3: Ctrl+Y copies the card, answers nothing and keeps it armed (its keys still show); with a y in the same read it does neither.
    await view.raw('\u0019', 40);
    expect(clipboardTexts(view.all())).toEqual(['Trust files and pin these tools?']); expect(answers).toEqual([]); expect(view.frame()).toContain('y/n · Ctrl+Y copy');
    await view.raw('\u0019y', 40); expect(clipboardTexts(view.all())).toHaveLength(1);
    for (const keys of ['\u000e', `${ESC}y`, '\u000fy', 'yy', 'yes']) { await view.raw(keys, 40); expect(answers).toEqual([]); }
    expect(view.frame()).toContain('Trust files and pin these tools?');
    await settle(DECISION_ARM_DEFAULT + 80); expect(view.frame()).toContain('Text typed here');
    await view.press('y', 40); expect(answers).toEqual([]);
    await view.press(ENTER, 40); expect(answers).toEqual([]); // Not even the default cancellation.
    await view.press('y', 40); await view.press('n', 40);
    expect(answers).toEqual([true]);
  });
  it('a typed n says no; Enter and Ctrl+C give no answer (null)', async () => {
    const no: (boolean | null)[] = []; await settle(10); const first = question(no); await armed(first.frame, 'y/n'); await first.press('n', 40); expect(no).toEqual([false]);
    const enter: (boolean | null)[] = []; const second = question(enter); await armed(second.frame, 'y/n'); await second.press(ENTER, 40); expect(enter).toEqual([null]);
    const cancel: (boolean | null)[] = []; const third = question(cancel); await armed(third.frame, 'y/n'); await third.raw('\u0003', 40); expect(cancel).toEqual([null]);
  });
  // G2-3 (analysis 2026-10-18): the MCP trust, provider disconnect and profile apply questions were outside the approval cards' key-race guard,
  // so a y typed for the input just before the question appeared granted trust. Now it is swallowed, and a held key keeps the question unarmed.
  it('a y pressed as the question appears, or held through its arming, is swallowed; a deliberate y after the quiet period answers', async () => {
    const once: (boolean | null)[] = [], lone = question(once);
    await lone.press('y', 20); expect(once).toEqual([]);
    await armed(lone.frame, 'press it again'); await lone.press('y', 40); expect(once).toEqual([true]);
    const answers: (boolean | null)[] = [], view = question(answers);
    await view.press('y', 20); expect(answers).toEqual([]);
    expect(view.frame()).toContain('Trust files and pin these tools?'); expect(view.frame()).not.toContain('y/n'); // its keys are not shown until they count
    for (let elapsed = 0; elapsed < DECISION_ARM_DEFAULT * 2; elapsed += 30) { await view.raw('y', 30); expect(answers).toEqual([]); }
    await settle(DECISION_ARM_DEFAULT + 80); expect(view.frame()).toContain('Text typed here');
    await view.press('y', 40); expect(answers).toEqual([]);
    await view.press(DOWN, 40); await armed(view.frame, 'y/n'); await view.press('y', 40);
    expect(answers).toEqual([true]);
  });
});

describe('/provider seedless discovery window', () => {
  it.each(['en', 'tr'] as const)('seedless %s: choose address before discovering models; select exact id; an unpriced row stays locked', async locale => {
    const { port } = providerPort();
    const original = (await port.inspect()).kinds.find(kind => kind.id === 'local-openai')!;
    const target = { ...original, keyStored: false, models: [], modelBlocked: null, discoversModels: true };
    const listed: unknown[] = [], connected: unknown[] = [];
    const dynamic: ProviderPanelPort = { ...port, inspect: async () => ({ title: 'Providers', kinds: [target], notes: [] }),
      listModels: async (kind, endpoint) => { listed.push({ kind, endpoint }); return [
        { id: 'seed:Org/Exact:Q4', label: 'Org/Exact:Q4', detail: 'Org/Exact:Q4' },
        { id: 'seed:unpriced', label: 'Unpriced', detail: 'unpriced', blocked: 'PRICE REQUIRED: choose a priced provider or loopback' }]; },
      connectModel: async request => { connected.push(request); return { connected: true, title: 'Connected exact ID', lines: [], summary: 'Exact ID connected', approvalId: null }; } };
    const { element, calls } = panel('provider', { provider: dynamic }, locale), screen = mount(element, 100, 40);
    await settle(80); await screen.press(`${ENTER}${DOWN}${ENTER}`, 80);
    expect(listed).toEqual([]); // opening the address picker grants no request
    await screen.press(ENTER, 100);
    expect(listed).toEqual([{ kind: 'local-openai', endpoint: original.endpointChoices[0]!.url }]);
    expect(screen.frame()).toContain('Org/Exact:Q4');
    await screen.press(`${DOWN}${ENTER}`, 60);
    expect(screen.frame()).toContain('PRICE REQUIRED'); expect(connected).toEqual([]);
    await screen.press(`${'\u001b[A'}${ENTER}`, 100);
    expect(connected).toEqual([{ kind: 'local-openai', endpoint: original.endpointChoices[0]!.url, model: 'seed:Org/Exact:Q4' }]);
    expect(screen.frame()).toContain('Connected exact ID'); expect(calls.notices).toEqual([]);
    await screen.press(ENTER, 80); expect(calls.notices).toEqual([{ level: 'info', text: 'Exact ID connected' }]);
  });

  it('a failed discovery reports the error and returns to the provider list without a connection', async () => {
    const { port } = providerPort(), original = (await port.inspect()).kinds.find(kind => kind.id === 'local-openai')!;
    const { element, calls } = panel('provider', { provider: { ...port,
      inspect: async () => ({ title: 'Providers', kinds: [{ ...original, keyStored: false, models: [], modelBlocked: null, discoversModels: true }], notes: [] }),
      listModels: async () => { throw Object.assign(new Error('unreachable'), { code: 'MODEL_CONNECT_DISCOVERY_UNAVAILABLE' }); } } });
    const screen = mount(element); await settle(80);
    await screen.press(`${ENTER}${DOWN}${ENTER}${ENTER}`, 100);
    expect(calls.errors).toEqual([]); expect(screen.frame()).toContain('ERR:MODEL_CONNECT_DISCOVERY_UNAVAILABLE');
    expect(calls.notices).toEqual([]); expect(screen.frame()).toContain('Providers');
  });

});

describe('/model in the workline: the pin rides on the next turn', () => {
  it('a bare /model opens the window; the chosen model is the next turn\'s exact reference, and later turns keep it', async () => {
    const { port } = modelPort(MODELS);
    const seen: unknown[] = [];
    const streamTurn = async function* (_messages: unknown, _signal: AbortSignal, turn?: { reference?: unknown }) {
      seen.push(turn?.reference ?? null); yield { kind: 'text' as const, text: 'ok' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, streamTurn, panels: { ports: { model: { inspect: port.inspect } }, labels: terminalPanelLabels('en') } });
    mounted.push(view.instance);
    await settleWorkline(40);
    view.stdin.write(`hello${ENTER}`);
    await until(() => seen.length === 1, 'first turn');
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
    await settleWorkline(60);
    for (const key of [DOWN, DOWN, ENTER]) { view.stdin.write(key); await settleWorkline(30); }
    view.stdin.write(ENTER);
    await until(() => view.stdout.text.includes('This session uses fast (local-openai) from the next turn'), 'pinned');
    view.stdin.write(`again${ENTER}`);
    await until(() => seen.length === 2, 'second turn');
    view.stdin.write(`and again${ENTER}`);
    await until(() => seen.length === 3, 'third turn');
    expect(seen).toEqual([null, ref('fast'), ref('fast')]);
  });

  it('without the streamed turn (the only one that carries a pin) /model opens no window', async () => {
    const unchosen = { ...MODELS, choices: MODELS.choices.map(choice => ({ ...choice, configured: false })) };
    const named: unknown[] = []; let stale = false, idle = true, restarts = 0, handed: { commandId: string; scopeId: string; folder: string; intent: string; destination: 'command' } | null = null;
    const { port } = modelPort(unchosen);
    // Acceptance walk B: setup connected a model in this session; after it the status row says to choose one, never "No model connected".
    const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, panels: { ports: { model: { inspect: port.inspect } }, labels: terminalPanelLabels('en') },
      model: 'No model connected — /provider', modelUnchosen: 'select a model (/model)', onboarding: { modelDraft: 'unused', open: async () => handed },
      // Acceptance walk L5: setup's writes left the service on older restart-apply values; the governed restart card opens right after setup.
      serviceInstance: async () => `seen-${restarts}`, restartService: async inspected => { named.push(inspected); return `RESTARTED-${++restarts}`; }, serviceStale: async () => stale, serviceIdle: async () => idle, serviceStaleReason: 'SETUP-REASON' });
    mounted.push(view.instance);
    await settleWorkline(40);
    view.stdin.write(`/model${ENTER}`);
    await settleWorkline(150);
    expect(view.stdout.frame).not.toContain('Models · scope');
    view.stdin.write(`/setup${ENTER}`);
    await until(() => view.stdout.frame.includes('select a model (/model)'), 'status row after setup');
    expect(view.stdout.frame).not.toContain('No model connected'); expect(view.stdout.frame).not.toContain('Restart the runtime service?');
    // Walk A5/B4: setup left the service stale with no work in flight: it restarts as setup's last step, one result line and no card, then the
    // line setup hands on (E1 hands on `/model`) runs as that command, never as a chat turn.
    stale = true; handed = { commandId: 'setup-handed', scopeId: 's', folder: '/tmp', intent: '/help', destination: 'command' }; view.stdin.write(`/setup${ENTER}`);
    await until(() => /RESTARTED-1[\s\S]*\/service-restart/u.test(view.stdout.text), 'restart without a card, then the handed command');
    expect(view.stdout.text).not.toContain('Restart the runtime service?');
    // Work in flight keeps the card (walk B2: it says why); it opens behind the composer, so keys typed meanwhile stay in the input and never answer it.
    idle = false; handed = null; view.stdin.write(`/setup${ENTER}`);
    await until(() => view.stdout.frame.includes('Restart the runtime service?'), 'restart card after setup'); expect(view.stdout.frame).toContain('SETUP-REASON');
    view.stdin.write('y'); await settleWorkline(150); expect(restarts).toBe(1); expect(view.stdout.frame).toContain('Restart the runtime service?');
    view.stdin.write('\u007f\u000f'); await settleWorkline(80); view.stdin.write('y'); await until(() => restarts === 2, 'restart through the card after Ctrl+O'); expect(named).toEqual(['seen-0', 'seen-1']);
    expect(view.stdout.text).not.toContain('unused');
  });

  it('Astra 2452 P1: a pin belongs to its conversation — /clear starts unpinned, /resume brings back that conversation\'s own pin, never another\'s', async () => {
    const { port } = modelPort(MODELS);
    const turns: { sessionId: string; reference: unknown }[] = [];
    const usageTotals: unknown[] = [];
    const saved = new Map<string, readonly { role: 'user' | 'assistant'; content: string }[]>();
    const streamTurn = async function* (_messages: unknown, _signal: AbortSignal, turn?: { sessionId?: string; reference?: unknown }) {
      turns.push({ sessionId: turn?.sessionId ?? '-', reference: turn?.reference ?? null });
      yield { kind: 'usage' as const, promptTokens: 100, completionTokens: 1, reasoningTokens: null, cache: { promptTokens: 100, writeTokens: 10, readTokens: JSON.stringify(turn?.reference) === JSON.stringify(ref('fast')) ? 60 : 20 } }; yield { kind: 'text' as const, text: 'ok' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const sessions = { async save(input: { sessionId: string; messages: readonly { role: 'user' | 'assistant'; content: string }[] }) { saved.set(input.sessionId, input.messages); },
      async list() { return [...saved.entries()].map(([sessionId, messages]) => ({ sessionId, updatedAtMs: 1, messages: messages.length, preview: 'p' })); },
      async load(id: string) { return saved.get(id) ?? null; } };
    const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, streamTurn, sessions: sessions as never, inspect: { usage: async (_args, view) => { usageTotals.push(view.usage); return ['SESSION-USAGE']; } }, target: 'scope', model: 'configured-model', panels: { ports: { model: { inspect: port.inspect } }, labels: terminalPanelLabels('en') } });
    mounted.push(view.instance);
    await settleWorkline(40);
    const pick = async (keys: string[], model: string) => {
      view.stdin.write(`/model${ENTER}`);
      await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
      await settleWorkline(60);
      for (const key of [...keys, ENTER]) { view.stdin.write(key); await settleWorkline(30); }
      view.stdin.write(ENTER);
      await until(() => view.stdout.text.includes(`This session uses ${model} (${MODELS.choices.find(choice => choice.label === model)!.group}) from the next turn`), `pinned ${model}`);
      await until(() => !view.stdout.frame.includes('Models · scope'), 'window closed');
    };
    const say = async (text: string, count: number) => { view.stdin.write(`${text}${ENTER}`); await until(() => turns.length === count, text); await settleWorkline(40); };
    // Conversation A pins L (fast). The status is a separate live model segment.
    await pick([DOWN, DOWN], 'fast');
    expect(view.stdout.frame).toMatch(/scope.*fast.*READY/u);
    await say('a1', 1);
    const a = turns[0]!.sessionId;
    expect(turns[0]).toEqual({ sessionId: a, reference: ref('fast') });
    // /clear: conversation B starts without a pin (the configured model), then pins R (chat).
    view.stdin.write(`/clear${ENTER}`); await until(() => view.stdout.text.includes('NEW-SESSION'), 'new session'); await settleWorkline(40);
    await say('b0', 2);
    const b = turns[1]!.sessionId;
    expect(b).not.toBe(a); expect(turns[1]!.reference).toBeNull();
    expect(view.stdout.frame).not.toMatch(/scope.*fast.*READY/u);
    await pick([], 'chat');
    await say('b1', 3);
    expect(turns[2]).toEqual({ sessionId: b, reference: ref('chat') });
    view.stdin.write(`/usage${ENTER}`); await until(() => usageTotals.length === 1, 'B usage');
    expect(usageTotals[0]).toMatchObject({ reports: 2, cache: { readTokens: 40, writeTokens: 20, promptTokens: 200 } });
    // /resume A: A's own pin (L) again; nothing of A goes to R.
    view.stdin.write(`/resume ${a}${ENTER}`); await until(() => view.stdout.text.includes(`RESUMED`), 'resumed'); await settleWorkline(40);
    await say('a2', 4);
    expect(view.stdout.frame).toMatch(/scope.*fast.*READY/u);
    expect(turns[3]).toEqual({ sessionId: a, reference: ref('fast') });
    view.stdin.write(`/usage${ENTER}`); await until(() => usageTotals.length === 2, 'A usage restored');
    expect(usageTotals[1]).toMatchObject({ reports: 2, cache: { readTokens: 120, writeTokens: 20, promptTokens: 200 } });
    expect(turns.filter(turn => turn.sessionId === a).map(turn => turn.reference)).toEqual([ref('fast'), ref('fast')]);
    // The window shows the resumed conversation's own pin.
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window again'); await settleWorkline(60);
    expect(view.stdout.frame).toContain('fast (local-openai) · this session'); expect(view.stdout.frame).not.toContain('chat (local-openai) · default · this session');
  });

  it('/provider without its port says the part is unavailable here (no chat turn)', async () => {
    const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, panels: { ports: {}, labels: terminalPanelLabels('en') } });
    mounted.push(view.instance);
    await settleWorkline(40);
    view.stdin.write(`/provider${ENTER}`);
    await until(() => view.stdout.text.includes('provider'), 'unavailable notice');
    expect(view.stdout.text).not.toContain('UNKNOWN');
  });
});

describe('stage 1 budget window (/model and /provider)', () => {
  const UP = '\u001B[A', RIGHT = '\u001B[C';
  const view = (overrides: Partial<BudgetPanelView> = {}): BudgetPanelView => ({ action: 'create', current: null, note: null, frozen: false, presets: [5, 10, 25, 50, 100],
    min: 1, max: 1000, step: 1, start: 5, ...overrides });
  const budgetPort = (value: BudgetPanelView) => {
    const applied: unknown[] = [];
    const port: BudgetPanelPort = { inspect: async () => value, apply: async request => { applied.push(request);
      return { ok: true, line: `Budget set: ${request.usd} USD` }; } };
    return { port, applied };
  };

  it.each([5, 8.63, 10])('warns only when the selected 5 USD limit is at or below settled spending %s, before any write', async settledUsd => {
    const budget = budgetPort(view({ action: 'change', current: '15 USD (revision 4)', settledUsd })), { port } = modelPort(MODELS);
    const { element } = panel('model', { model: { ...port, budget: budget.port } }, 'tr');
    const screen = mount(element, 100, 40, true); await settle(80);
    await screen.press(`${ENTER}${ENTER}`);
    expect(screen.frame()).toContain('Seçilen limit (5 USD)'); expect(screen.frame()).toContain('Yeni çağrılar'); expect(screen.frame()).toContain('reddedilir');
    expect(screen.frame()).not.toContain('\u001b['); expect(budget.applied).toEqual([]);
  });

  it('does not warn for a selected amount above the settled total', async () => {
    const budget = budgetPort(view({ action: 'change', current: '15 USD (revision 4)', settledUsd: 4.99 })), { port } = modelPort(MODELS);
    const { element } = panel('model', { model: { ...port, budget: budget.port } }, 'tr');
    const screen = mount(element); await settle(80); await screen.press(`${ENTER}${ENTER}`);
    expect(screen.frame()).not.toContain('Yeni çağrılar reddedilir'); expect(budget.applied).toEqual([]);
  });

  it('/model offers "Create budget" first (no scope step); presets, confirm, one system line; nothing is sent before the confirm', async () => {
    const budget = budgetPort(view({ start: 10 })), { port, pins } = modelPort(MODELS);
    const { element, calls } = panel('model', { model: { ...port, budget: budget.port } });
    const screen = mount(element, 100, 40);
    await settle(80);
    expect(screen.frame()).toContain('Create budget');
    await screen.press(ENTER);
    for (const preset of ['5 USD', '10 USD', '25 USD', '50 USD', '100 USD', 'Another amount (arrow keys)']) expect(screen.frame()).toContain(preset);
    expect(screen.frame()).not.toContain('This session only');
    await screen.press(ENTER);
    expect(screen.frame()).toContain("Set this scope's shared budget to 10 USD?");
    expect(budget.applied).toEqual([]);
    // Owner 108: the confirm list is a decision window with no filter. A typed n is text (it used to filter, and Enter then sent the
    // "confirm" row left on top); its Enter sends nothing and neither does Esc.
    await armed(screen.frame, CONFIRM_KEYS);
    await screen.press('n'); expect(screen.frame()).toContain('Text typed here');
    await screen.press(ENTER, 80); expect(budget.applied).toEqual([]); expect(screen.frame()).toContain("Set this scope's shared budget to 10 USD?");
    await screen.press(ESC); expect(budget.applied).toEqual([]);
    await screen.press(`${DOWN}${ENTER}`);
    expect(screen.frame()).toContain("Set this scope's shared budget to 25 USD?");
    expect(budget.applied).toEqual([]);
    await armed(screen.frame, CONFIRM_KEYS); await screen.press(ENTER, 80);
    expect(budget.applied).toEqual([{ action: 'create', usd: 25, unfreeze: false }]);
    expect(calls.notices).toEqual([{ level: 'info', text: 'Budget set: 25 USD' }]); expect(calls.closed).toBe(1); expect(pins).toEqual([]);
  });

  it('R2c: a USD budget row is not offered when every listed model is billed by subscription; one metered model keeps it', async () => {
    const billed = (billing: ModelPanelChoice['billing'][]) => ({ ...MODELS, choices: MODELS.choices.map((choice, index) => ({ ...choice, billing: billing[index] })) });
    for (const [billing, shown] of [[['subscription', 'subscription', 'subscription'], false], [['subscription', 'metered', 'subscription'], true]] as const) {
      const screen = mount(panel('model', { model: { ...modelPort(billed([...billing])).port, budget: budgetPort(view()).port } }).element, 100, 40);
      await settle(80);
      expect(screen.frame().includes('Create budget')).toBe(shown); expect(screen.frame()).toContain('chat');
    }
  });

  it('another amount is stepped with the arrow keys within bounds; digits never type an amount', async () => {
    const budget = budgetPort(view({ max: 7 })), { port } = modelPort(MODELS);
    const { element, calls } = panel('model', { model: { ...port, budget: budget.port } });
    const screen = mount(element, 100, 40);
    await settle(80);
    await screen.press(ENTER); await screen.press(`${UP}${ENTER}`);
    expect(screen.frame()).toContain('Budget in USD (whole dollars)');
    await armed(screen.frame, '←→ step'); // owner 108: the stepper and the confirm list after it are decision windows
    await screen.press(`99${RIGHT}${RIGHT}${RIGHT}${RIGHT}`);
    // 5 → 7: the bound stops the step; the typed 9s changed nothing.
    expect(screen.frame()).toContain('7'); expect(screen.frame()).not.toContain('99');
    await screen.press(ENTER);
    expect(screen.frame()).toContain("Set this scope's shared budget to 7 USD?");
    expect(budget.applied).toEqual([]); await armed(screen.frame, CONFIRM_KEYS); await screen.press(ENTER, 80);
    expect(budget.applied).toEqual([{ action: 'create', usd: 7, unfreeze: false }]); expect(calls.closed).toBe(1);
  });

  it('/provider: "Change budget" for a frozen account offers to lift the freeze; cancel sends nothing (Turkish)', async () => {
    const budget = budgetPort(view({ action: 'change', current: '25 USD (revizyon 2) · aşım sonrası donduruldu', frozen: true, start: 25 }));
    const provider: ProviderPanelPort = { inspect: async () => ({ title: 'Sağlayıcılar', kinds: [], notes: [] }), endpoint: () => ({ ok: false, reason: '-' }),
      connect: async () => { throw new Error('unreached'); }, disconnect: async () => [], transparency: [], budget: budget.port } as never;
    const { element, calls } = panel('provider', { provider }, 'tr');
    const screen = mount(element, 100, 40);
    await settle(80);
    expect(screen.frame()).toContain('Bütçeyi değiştir'); expect(screen.frame()).toContain('Şu anki bütçe: 25 USD (revizyon 2)');
    await screen.press(ENTER);
    expect(screen.frame()).toMatch(/>.*25 USD/u);
    await screen.press(`${DOWN}${ENTER}`);
    expect(screen.frame()).toContain('Bu kapsamın ortak bütçesi 50 USD olsun mu?');
    expect(screen.frame()).toContain('Evet, ayarla ve aşım dondurmasını kaldır');
    await armed(screen.frame, CONFIRM_KEYS_TR); await screen.press(`${DOWN}${DOWN}${ENTER}`); // owner 108: the confirm list arms each time it opens
    expect(budget.applied).toEqual([]);
    expect(screen.frame()).toMatch(/>.*25 USD/u);
    await screen.press(`${DOWN}${ENTER}`); await armed(screen.frame, CONFIRM_KEYS_TR); await screen.press(`${DOWN}${ENTER}`, 80);
    expect(budget.applied).toEqual([{ action: 'change', usd: 50, unfreeze: true }]);
    expect(calls.notices).toEqual([{ level: 'info', text: 'Budget set: 50 USD' }]);
  });
});

describe('CACHE-SLICE1: the governed cache migration row and the model-switch question', () => {
  it('Responses migration in /model shows a Turkish preview, writes once on confirmation and opens an existing approval; cancel writes nothing', async () => {
    for (const confirm of [true, false]) {
      const { port, pins } = modelPort(MODELS), applied: number[] = [];
      const protocol = { inspect: async () => ({ detail: '1 model Responses kullanabilir', lines: [{ label: 'GPT-6.1 Sol', text: 'Chat Completions → Responses; API anahtarı korunur.' }] }),
        apply: async (): Promise<ConfigPanelOutcome> => { applied.push(1); return { status: 'approval-pending', lines: ['Onay bekleniyor.'], approvalId: 'protocol-approval' }; } };
      const { element, calls } = panel('model', { model: { ...port, protocol } }, 'tr');
      const screen = mount(element, 140, 40); await settle(80);
      expect(screen.frame()).toContain('Güncel protokole geç');
      await screen.press(ENTER); expect(screen.frame()).toContain('API anahtarı korunur'); expect(applied).toEqual([]);
      await armed(screen.frame, CONFIRM_KEYS_TR); await screen.press(confirm ? ENTER : ESC, 80);
      expect(applied).toEqual(confirm ? [1] : []); expect(calls.approvals).toEqual(confirm ? ['protocol-approval'] : []); expect(pins).toEqual([]);
    }
  });
  const COST = { detail: '1 model(s) without a cache choice', lines: [{ label: '', text: 'WHAT-CHANGES' },
    { label: 'claude-sonnet-5-5', text: 'a cache write costs 1.25× the input price, a cache read 0.05×; it pays back after 1 reuse(s) within 5 minutes' }] };
  const cachePort = (status: 'applied' | 'approval-pending' = 'applied') => {
    const applied: number[] = [];
    const port = { inspect: async () => COST, apply: async (): Promise<ConfigPanelOutcome> => { applied.push(1);
      return status === 'applied' ? { status, lines: ['Prompt cache (5 min) turned on for 1 model(s).'], approvalId: null } : { status, lines: ['WAITS'], approvalId: 'approval-cache' }; } };
    return { port, applied };
  };
  it('/model lists the row; the window shows the cost note first; nothing is written before Yes; Yes writes once through the port', async () => {
    const cache = cachePort(), { port, pins } = modelPort(MODELS);
    const { element, calls } = panel('model', { model: { ...port, cache: cache.port } });
    const screen = mount(element, 140, 40); await settle(80);
    expect(screen.frame()).toContain('Turn on prompt cache (5 min)'); expect(screen.frame()).toContain('1 model(s) without a cache choice');
    await screen.press(ENTER);
    expect(screen.frame()).toContain('Turn on prompt cache (5 min)?'); expect(screen.frame()).toContain('1.25× the input price');
    expect(screen.frame()).toContain('Yes, turn it on (5 min)'); expect(cache.applied).toEqual([]);
    // Owner 108: the confirm list is a decision window. Typed text and its Enter write nothing; the next Enter is the answer.
    await armed(screen.frame, CONFIRM_KEYS);
    await screen.press('yes'); await screen.press(ENTER, 80);
    expect(cache.applied).toEqual([]); expect(calls.closed).toBe(0); expect(screen.frame()).toContain('Nothing was chosen.');
    await screen.press(ENTER, 80);
    expect(cache.applied).toEqual([1]); expect(calls.notices).toEqual([{ level: 'info', text: 'Prompt cache (5 min) turned on for 1 model(s).' }]);
    expect(calls.closed).toBe(1); expect(pins).toEqual([]);
  });

  it('"No" and Esc write nothing; a held write opens its approval card (Turkish row on /provider)', async () => {
    const cancel = cachePort(), { port } = modelPort(MODELS);
    const first = panel('model', { model: { ...port, cache: cancel.port } });
    const screen = mount(first.element, 140, 40); await settle(80);
    await screen.press(ENTER); await armed(screen.frame, CONFIRM_KEYS); await screen.press(`${DOWN}${ENTER}`, 80);
    expect(cancel.applied).toEqual([]); expect(first.calls.closed).toBe(1);
    const held = cachePort('approval-pending');
    const provider: ProviderPanelPort = { inspect: async () => ({ title: 'Sağlayıcılar', kinds: [], notes: [] }), endpoint: () => ({ ok: false, reason: '-' }),
      connect: async () => { throw new Error('unreached'); }, disconnect: async () => [], transparency: [], cache: held.port } as never;
    const second = panel('provider', { provider }, 'tr');
    const tr = mount(second.element, 140, 40); await settle(80);
    expect(tr.frame()).toContain('Önbelleği aç (5 dk)');
    await tr.press(ENTER); expect(tr.frame()).toContain('Evet, aç (5 dk)');
    expect(held.applied).toEqual([]); await armed(tr.frame, CONFIRM_KEYS_TR); await tr.press(ENTER, 80);
    expect(held.applied).toEqual([1]); expect(second.calls.approvals).toEqual(['approval-cache']);
  });

  const switchPort = (tokens: number | null) => {
    const pins: { model: string; fresh: boolean | undefined }[] = [];
    const port: ModelPanelPort = { inspect: async () => MODELS, pinned: () => null, largeContext: () => tokens,
      pin: (choice, fresh) => { pins.push({ model: choice.reference.modelId, fresh }); } };
    return { port, pins };
  };
  it('large context and scope use one confirmation; Esc never pins; small context stays fluent', async () => {
    for (const [answer, fresh] of [[`${DOWN}${DOWN}${ENTER}`, true], [ENTER, false]] as const) {
      const { port, pins } = switchPort(60_000), { element, calls } = panel('model', { model: port });
      const screen = mount(element, 140, 40); await settle(80);
      await screen.press(`${DOWN}${DOWN}${ENTER}`);
      expect(pins).toEqual([]);
      expect(screen.frame()).toContain('New context');
      expect(screen.frame()).toContain('Continue (the whole history');
      await armed(screen.frame, SCOPE_KEYS); await screen.press(answer, 60);
      expect(pins).toEqual([{ model: 'fast', fresh }]);
      expect(calls.notices.map(item => item.text).join('\n')).toContain(fresh ? 'New context for fast' : 'fast continues with the whole history');
    }
    const esc = switchPort(60_000), escaped = panel('model', { model: esc.port });
    const screen = mount(escaped.element, 140, 40); await settle(80);
    await screen.press(`${DOWN}${DOWN}${ENTER}`); await armed(screen.frame, SCOPE_KEYS); await screen.press(ESC, 60); // an Esc that counts
    expect(esc.pins).toEqual([]);
    const small = switchPort(null), quiet = panel('model', { model: small.port });
    const other = mount(quiet.element, 140, 40); await settle(80);
    await other.press(`${DOWN}${DOWN}${ENTER}`); await armed(other.frame, SCOPE_KEYS); await other.press(ENTER, 60);
    expect(small.pins).toEqual([{ model: 'fast', fresh: false }]);
  });

  it('in the workline, "new context" keeps the person\'s own messages and leaves answers behind; the next turn carries the new pin', async () => {
    const turns: { messages: { role: string; content: string }[]; reference: unknown }[] = [];
    const streamTurn = async function* (messages: unknown, _signal: AbortSignal, turn?: { reference?: unknown }) {
      turns.push({ messages: structuredClone(messages) as never, reference: turn?.reference ?? null });
      yield { kind: 'context' as const, promptTokens: 60_000, windowTokens: 200_000, quality: 'provider-count' as const };
      yield { kind: 'text' as const, text: `ANSWER-${turns.length}` }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mountWorkline({ labels: WORKLINE_TEST_LABELS, streamTurn, panels: { ports: { model: { inspect: async () => MODELS } }, labels: terminalPanelLabels('en') } });
    mounted.push(view.instance);
    await settleWorkline(40);
    view.stdin.write(`keep answers short${ENTER}`);
    await until(() => turns.length === 1 && view.stdout.text.includes('ANSWER-1'), 'first turn');
    view.stdin.write(`/model${ENTER}`);
    await until(() => view.stdout.frame.includes('Models · scope'), 'model window');
    await settleWorkline(60);
    for (const key of [DOWN, DOWN, ENTER]) { view.stdin.write(key); await settleWorkline(30); }
    await until(() => view.stdout.frame.includes('New context'), 'single switch confirmation');
    for (const key of [DOWN, DOWN, ENTER]) { view.stdin.write(key); await settleWorkline(30); }
    await until(() => view.stdout.text.includes('New context for fast'), 'fresh context notice');
    view.stdin.write(`next${ENTER}`);
    await until(() => turns.length === 2, 'second turn');
    expect(turns[1]!.reference).toEqual(ref('fast'));
    expect(turns[1]!.messages.map(message => message.role)).toEqual(['system', 'user', 'user']);
    expect(turns[1]!.messages.slice(1).map(message => message.content)).toEqual(['keep answers short', 'next']);
    expect(JSON.stringify(turns[1]!.messages)).not.toContain('ANSWER-1');
  });
});

/** TERM-PANEL (owner 2026-10-19): the window in a frame — its height (border to border), how often a text shows inside it, its key-hint rows. */
function windowShape(frame: string, title: string) {
  const lines = frame.split('\n'), top = lines.findIndex(line => line.startsWith('╭')), bottom = lines.findIndex((line, index) => index > top && line.startsWith('╰'));
  const inside = lines.slice(top + 1, bottom);
  return { height: bottom - top + 1, titles: inside.filter(line => line.includes(title)).length, hints: inside.filter(line => /Esc /u.test(line)).length };
}

describe('TERM-PANEL: /provider, /model, budget and cache windows draw one title and one key-hint row and keep one height', () => {
  it('/provider: Loading, the kinds, a kind\'s actions, the address list and a locked kind', async () => {
    const loading = mount(panel('provider', { provider: { ...providerPort().port, inspect: () => new Promise<ProviderPanelView>(() => undefined) } }).element);
    await settle(80);
    const height = windowShape(loading.frame(), 'Providers').height;
    const view = mount(panel('provider', { provider: providerPort().port }).element);
    await settle(80);
    const shapes = [windowShape(view.frame(), 'Providers')];
    await view.press(`${DOWN}${ENTER}`); shapes.push(windowShape(view.frame(), 'Providers'));
    expect(view.frame()).toContain('Providers › Local server');
    await view.press(ENTER);
    expect(view.frame()).toContain('vLLM on this machine');
    const address = windowShape(view.frame(), 'Address');
    await view.press(ESC, 80); await view.press(DOWN);
    expect(view.frame()).toContain('Not available yet.'); shapes.push(windowShape(view.frame(), 'Providers'));
    expect([...shapes, address]).toEqual([...shapes, address].map(() => ({ height, titles: 1, hints: 1 })));
  });
  it('/model: the models, a blocked one with its reason and the scope step', async () => {
    const view = mount(panel('model', { model: modelPort(MODELS).port }).element);
    await settle(80);
    const shapes = [windowShape(view.frame(), 'Models · scope')];
    await view.press(DOWN); expect(view.frame()).toContain('NOT-ACTIVE'); shapes.push(windowShape(view.frame(), 'Models · scope'));
    // Owner 108: the scope step shows its key-hint row once it is armed.
    await view.press(`\u001B[A${ENTER}`); expect(view.frame()).toContain('This session only'); await armed(view.frame, SCOPE_KEYS); shapes.push(windowShape(view.frame(), 'Models · scope'));
    expect(shapes.every(shape => shape.titles === 1 && shape.hints === 1 && shape.height === shapes[0]!.height), JSON.stringify(shapes)).toBe(true);
  });
  it('budget (amount, then confirm with its question as the title) and the cache confirm', async () => {
    const budget: BudgetPanelPort = { inspect: async () => ({ action: 'create', current: null, note: null, frozen: false, presets: [5, 10], min: 1, max: 100, step: 1, start: 5 }),
      apply: async () => ({ ok: true, line: 'set' }) };
    const view = mount(panel('model', { model: { ...modelPort(MODELS).port, budget } }).element);
    await settle(80); await view.press(ENTER);
    const amount = windowShape(view.frame(), 'Create budget');
    await view.press(ENTER); await armed(view.frame, CONFIRM_KEYS); // owner 108: a confirm list shows its key-hint row once it is armed
    const confirm = windowShape(view.frame(), "Set this scope's shared budget to 5 USD?");
    expect([amount, confirm]).toEqual([{ height: amount.height, titles: 1, hints: 1 }, { height: amount.height, titles: 1, hints: 1 }]);
    const cache = { inspect: async () => ({ detail: 'one', lines: [{ label: '', text: 'WHAT-CHANGES' }] }),
      apply: async (): Promise<ConfigPanelOutcome> => ({ status: 'applied', lines: ['on'], approvalId: null }) };
    const cached = mount(panel('model', { model: { ...modelPort(MODELS).port, cache } }).element);
    await settle(80); await cached.press(ENTER); await armed(cached.frame, CONFIRM_KEYS);
    expect(windowShape(cached.frame(), 'Turn on prompt cache (5 min)?')).toMatchObject({ titles: 1, hints: 1 });
  });
  it('workspace: the profiles, the Loading frame while the list is read and the workspaces', async () => {
    let release: () => void = () => undefined;
    const listed = new Promise<void>(resolve => { release = resolve; });
    const workspace = { inspect: async () => [{ id: 'profile-a', label: 'Profile A', detail: 'openai-api' }],
      list: async () => { await listed; return [{ id: 'ws-1', name: 'Workspace one' }, { id: 'ws-2', name: 'Workspace two' }]; },
      apply: async (): Promise<ConfigPanelOutcome> => ({ status: 'applied', lines: ['set'], approvalId: null }) };
    const view = mount(panel('model', { model: { ...modelPort(MODELS).port, workspace } }).element);
    await settle(80); await view.press(ENTER);
    const shapes = [windowShape(view.frame(), 'Provider workspace')];
    await view.press(ENTER); expect(view.frame()).toContain('Loading'); shapes.push(windowShape(view.frame(), 'Provider workspace'));
    release(); await settle(80); expect(view.frame()).toContain('Workspace two'); shapes.push(windowShape(view.frame(), 'Provider workspace'));
    expect(shapes).toEqual(shapes.map(() => ({ height: shapes[0]!.height, titles: 1, hints: 1 })));
  });
});


it('U1 confirms the named project before masked key entry and carries that consent once to the connection', async () => {
  const { port, requests } = providerPort();
  let prepared = 0;
  const reviewStore: NonNullable<ProviderWindowPort['reviewStore']> = ask => ask({ title: 'Adopt this encrypted store as current?',
    lines: [{ label: 'Scope', text: 'installation' }], prompt: 'y confirm this store' });
  const provider = { ...port, reviewStore, prepareKey: async () => { prepared++; return { grant: true, lines: [{ label: 'Project', text: 'This key will be used in project ERP-DEMO.' }] }; } };
  const { element, calls } = panel('provider', { provider });
  const view = mount(element, 100, 40);
  await settle(80);
  await view.press(`${ENTER}${ENTER}`, 80);
  expect(prepared).toBe(0); expect(requests).toEqual([]);
  await armed(view.frame, 'y confirm this store');
  expect(view.frame()).toContain('Adopt this encrypted store as current?');
  await view.press('y', 80);
  expect(prepared).toBe(1); expect(requests).toEqual([]);
  expect(view.frame()).toContain('This key will be used in project ERP-DEMO.');
  expect(view.frame()).not.toContain('TRANSPARENCY-NOTE');
  await armed(view.frame, 'y use it'); await view.press('y', 80);
  expect(view.frame()).toContain('TRANSPARENCY-NOTE');
  await view.press(CANARY, 40); await view.press(ENTER, 120);
  expect(requests).toEqual([{ kind: 'anthropic-api', endpoint: null, key: CANARY, grant: true }]);
  expect(view.all()).not.toContain(CANARY); expect(calls.errors).toEqual([]);
});

it('a window the chat opened for one connection shows why it could not go on before it closes', async () => {
  const { port } = providerPort(); let closed = 0;
  const provider = { ...port, prepareKey: async () => { throw new Error('THE-KEY-STORE-IS-CLOSED'); } };
  const view = mount(createElement(ProviderPanel, { port: provider, labels: terminalPanelLabels('en'), push: () => undefined, onError: () => undefined, onClose: () => { closed++; }, focus: { kind: 'anthropic-api' } }), 100, 40);
  await settle(200); await armed(view.frame, 'y yes'); await view.press('y', 150);
  expect(closed).toBe(0); expect(view.frame()).toContain('THE-KEY-STORE-IS-CLOSED'); expect(view.frame()).toContain('Anthropic API');
  await view.press(ENTER, 80); expect(closed).toBe(1);
  const ready = mount(createElement(ProviderPanel, { port, labels: terminalPanelLabels('en'), push: () => undefined, onError: () => undefined, onClose: () => undefined, focus: { kind: 'anthropic-api' } }), 100, 40);
  await settle(200); await armed(ready.frame, 'y yes'); await ready.press('y', 150); expect(ready.frame()).toContain('Anthropic API · API key');
});

it('a window the chat opened starts nothing before the person chooses in it: no key, and a held Enter, reach no network, program or store', async () => {
  const { port, requests } = providerPort(); let prepared = 0, signIns = 0;
  const keyless = { ...KINDS, kinds: KINDS.kinds.map(kind => kind.id === 'local-openai' ? { ...kind, id: 'keyless', endpointEditable: false, keyName: null, keyRequired: false } : kind) };
  const provider = { ...port, inspect: async () => keyless, prepareKey: async () => { prepared++; return { grant: true, lines: [] }; } }, local = { ...port, prepareKey: provider.prepareKey };
  const open = (port: ProviderWindowPort, focus: { kind: string; address?: string }) => mount(createElement(ProviderPanel, { port, labels: terminalPanelLabels('en'), push: () => undefined, onError: () => undefined, onClose: () => undefined, focus }), 100, 40);
  const held = async (view: ReturnType<typeof mount>) => { for (let i = 0; i < 6; i++) await view.raw('\r', 20); await settle(150); };
  const bare = open(provider, { kind: 'keyless' }); await held(bare); expect(requests).toEqual([]);
  await until(() => bare.frame().includes('Nothing has been started or sent yet'), 'the first choice'); await armed(bare.frame, 'y yes'); await bare.press('y', 150); expect(requests).toHaveLength(1);
  const key = open(provider, { kind: 'anthropic-api' }); await held(key); expect(prepared).toBe(0);
  const typed = open(local, { kind: 'local-openai', address: 'http://127.0.0.1:9000' }); await held(typed); const list = open(local, { kind: 'local-openai' }); await held(list);
  expect(requests).toHaveLength(1); expect(prepared).toBe(0); expect(typed.frame()).toContain('http://127.0.0.1:9000'); expect(list.frame()).not.toContain('Use an API key?');
  const subscription = { kinds: ['keyless'], words: { ...terminalPanelLabels('en').provider, dirTitle: 'Sign-in folder', dirOwned: 'own folder', dirOther: 'other', banner: '' }, prepare: async () => ({ owned: '/own', lines: [] }), login: async () => { signIns++; return { signedIn: false, title: '', lines: [] }; } };
  const signIn = open({ ...provider, subscription } as unknown as ProviderWindowPort, { kind: 'keyless' }); await held(signIn); expect(signIn.frame()).toContain('own folder'); expect(signIns).toBe(0);
  await armed(signIn.frame, 'own folder'); await signIn.press(ENTER, 150); expect(signIns).toBe(1);
});

it('U1 optional-key local connections can skip custody and key entry explicitly', async () => {
  const { port, requests } = providerPort();
  let prepared = 0;
  const provider = { ...port, prepareKey: async () => { prepared++; throw new Error('custody must not run without a key'); } };
  const { element, calls } = panel('provider', { provider });
  const view = mount(element, 100, 40);
  await settle(80);
  await view.press(`${DOWN}${ENTER}${ENTER}`, 80); // local kind, Connect, address list
  await view.press(ENTER, 80); // existing local address
  expect(view.frame()).toContain('Use an API key?');
  await armed(view.frame, 'n without key'); await view.press('n', 100);
  expect(requests).toEqual([{ kind: 'local-openai', endpoint: 'http://127.0.0.1:8000', key: null }]);
  expect(prepared).toBe(0); expect(calls.errors).toEqual([]);
}, 90_000);

const inspectDelegationPermission = (policy: 'allow' | 'deny' | 'refused' | 'unknown') => async () => policy === 'unknown' ? null : {
  layers: ['global', 'project'] as const, decisions: (['global', 'project'] as const).map(layer => ({
    layer, decision: layer === 'project' ? policy : 'allow' as const, ruleId: 'company-profile-write' })) };

for (const widening of [true, false]) for (const fault of ['mutation', 'persist', 'post-write', 'untyped', 'observation'] as const)
  it(`PV R1: consent reports failed subscription changes (widening=${widening}) ${fault}`, async () => {
    // PV R1: actual consent UI + real provider port; faults occur before or after the fixture's delegate write.
    const { port } = providerPort();

    const kind = { ...KINDS.kinds[0]!, id: 'fixture-subscription', label: 'Fixture subscription', keyName: null }, requests: unknown[] = [];
    let persisted: readonly ('ai' | 'system')[] = widening ? [] : ['system'];
    const subscription = providerPanelPort('fixture-project', 'scope', { inspectDelegationPermission: inspectDelegationPermission('allow'), providerConnect: {
      kinds: [{ id: kind.id, labelKey: kind.label, available: true, endpointDefault: null, endpointEditable: false, keyRequired: false,
        secretName: null, probePath: null, endpointChoices: [], headlessLogin: true }], endpoint: () => ({ ok: false, reason: 'unused' }),
      probe: async () => { throw new Error('unused'); }, loginDir: async () => ({ owned: '/fixture/login' }),
      login: async () => ({ configDir: '/fixture/login', owned: true, exit: 'completed', signedIn: true, authMethod: null, subscriptionType: null }) },
      connectModel: async (_root, command) => {
        if (command.delegate && fault === 'mutation') throw ErrorRegistry.createError('POLICY_DENIED', { params: { connectPhase: 'before-profile-write' } });
        if (command.delegate) persisted = command.delegate;
        requests.push(command.delegate ?? null);
        if (command.delegate && ['persist', 'post-write', 'untyped'].includes(fault)) throw ErrorRegistry.createError('POLICY_DENIED',
          { params: fault === 'untyped' ? {} : { connectPhase: fault === 'persist' ? 'profile-write-started' : 'profile-written' } });
        return { status: 'connected', reference: { providerId: kind.id, providerVersion: 1, modelId: 'm', modelVersion: 1 }, models: [], notCarried: [], carriedModels: [],
          cli: { configDir: '/fixture/login', owned: true, delegate: [...persisted] }, steps: {}, tariff: 'unmetered' } as unknown as ModelConnectResult;
      }, inspectInvocableModels: async () => {
        if (requests.length > 1 && fault === 'observation') throw ErrorRegistry.createError('POLICY_DENIED');
        return { schemaVersion: 1, scopeId: 'scope', models: [] };
      } }, {}, 'en', () => 'POLICY_DENIED').subscription!;
    const provider: ProviderWindowPort = { ...port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription };
    const ui = mount(panel('provider', { provider }).element, 120, 40);
    await enterWhenStill(ui, 'Fixture subscription', () => ui.frame().includes('Sign in'), 'subscription actions loaded');
    await enterWhenStill(ui, 'Sign in', () => ui.frame().includes('Login directory'), 'login directory loaded');
    await ui.press(ENTER); // default directory; fake login in suspended Ink
    await until(() => ui.frame().includes('Who may use this login now:'), 'delegation loaded after login');
    expect(ui.frame()).toContain('Who may use this login now:');
    await armed(ui.frame, CONFIRM_KEYS); // owner 108: the consent list is a decision window; it stays armed while boxes are ticked
    await ui.press(`${DOWN}${ENTER}`, 60); // tick/untick system
    expect(requests).toEqual([null]);
    await ui.press(`\u001B[A${ENTER}`, 60); // confirm selection
    if (widening) {
      expect(ui.frame()).toContain('Let system');
      expect(requests).toEqual([null]); // approve-card-then-assert: Enter cannot consent; wait for armed hints and answer y.
      await armed(ui.frame, subscription.words.questionKeys); await ui.press('y', 100);
    }
    const summary = t(fault === 'mutation' ? 'tui.provider.login.notApplied' : fault === 'persist' || fault === 'untyped' ? 'tui.provider.login.unknown' : 'tui.provider.login.appliedUnverified', {}, 'en');
    expect(ui.frame().replace(/[\s│]/gu, '')).toContain(summary.replace(/\s/gu, ''));
    if (fault === 'persist' || fault === 'untyped') expect(ui.frame()).toContain('/provider'); expect(ui.frame()).toContain('POLICY_DENIED');
    expect(ui.frame()).not.toContain('Who may use this login now:');
    expect(persisted).toEqual(fault === 'mutation' ? widening ? [] : ['system'] : widening ? ['system'] : []);
    expect(requests).toHaveLength(fault === 'mutation' ? 1 : 2);
    mounted.pop()!.unmount();
  });

for (const locale of ['en', 'tr'] as const) for (const policy of ['deny', 'refused', 'unknown', 'allow', 'partial'] as const)
  it(`P-B9: subscription changes follow configuration policy in ${locale} ${policy}`, async () => {
    // P-B9: SettingsPanel → SubscriptionWindow with the production provider port (the policy read is a typed fixture).
    const { port } = providerPort();

    const kind = { ...KINDS.kinds[0]!, id: 'fixture-subscription', label: 'Fixture subscription', keyName: null }, delegated: unknown[] = [];
    const subscription = providerPanelPort('fixture-project', 'scope', { inspectDelegationPermission: inspectDelegationPermission(policy === 'partial' ? 'allow' : policy), providerConnect: {
      kinds: [{ id: kind.id, labelKey: kind.label, available: true, endpointDefault: null, endpointEditable: false, keyRequired: false,
        secretName: null, probePath: null, endpointChoices: [], headlessLogin: true, billing: 'subscription' }], endpoint: () => ({ ok: false, reason: 'unused' }), probe: async () => { throw new Error('unused'); },
      loginDir: async () => ({ owned: '/fixture/login' }), login: async () => ({ configDir: '/fixture/login', owned: true, exit: 'completed', signedIn: true, authMethod: null, subscriptionType: null }) },
      connectModel: async (_root, command) => { delegated.push(command.delegate ?? null);
        return { status: 'connected', reference: ref('m', kind.id), models: policy === 'partial' ? [
          { nativeId: 'older', state: 'connected', reference: ref('m', kind.id) },
          { nativeId: 'newer', state: 'cliTooOld', version: '2.1.353', minimum: '2.1.354', remainingDelegate: ['ai'] }] : [], notCarried: [], carriedModels: [],
          cli: { configDir: '/fixture/login', owned: true, delegate: command.delegate ?? (policy === 'partial' ? ['ai'] : []) }, steps: {}, tariff: 'unmetered' } as unknown as ModelConnectResult;
      } }, {}, locale, () => 'POLICY_DENIED').subscription!;
    const provider: ProviderWindowPort = { ...port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription };
    const { element, calls } = panel('provider', { provider }, locale), ui = mount(element, 180, 45);
    // Wait for each real screen (CI 41293916929 shard 15: three Enters 120 ms apart outran the login directory screen).
    const action = t('tui.provider.login.action', {}, locale).replace('…', '');
    await enterWhenStill(ui, kind.label, () => ui.frame().includes(action), 'subscription actions loaded');
    await enterWhenStill(ui, action, () => ui.frame().includes(t('tui.provider.login.dirTitle', {}, locale)), 'login directory loaded'); await ui.press(ENTER);
    if (policy === 'partial') {
      const remaining = t('headless.connect.remaining', { model: 'newer', classes: 'ai' }, locale);
      await until(() => ui.frame().includes(t('tui.provider.login.partial', {}, locale)), 'partial subscription consent loaded');
      expect(ui.frame()).toContain(remaining);
      await armed(ui.frame, t('tui.picker.hint_confirm', {}, locale));
      await ui.press(`${DOWN}${DOWN}${ENTER}`, 100);
      expect(ui.frame()).toContain(subscription.words.revokeCompatible);
      expect(ui.frame()).not.toContain(subscription.words.onlyYou);
      await ui.press(`\u001B[A\u001B[A${ENTER}`, 100);
      await until(() => delegated.length === 2 && !ui.frame().includes(subscription.words.revokeCompatible), 'partial revocation result');
      expect(ui.frame()).toContain(remaining);
      expect(delegated).toEqual([null, []]);
      await ui.press(ENTER);
      expect(calls.notices.at(-1)?.text).toContain('older');
      expect(calls.notices.at(-1)?.text).not.toContain('newer');
      expect(ui.frame()).not.toContain(subscription.words.onlyYou);
      expect(calls.errors).toEqual([]);
      mounted.pop()!.unmount();
      return;
    }
    await until(() => ui.frame().includes(subscription.words.configPolicy), 'consent with the config policy loaded');
    expect(ui.frame()).toContain(subscription.words.configPolicy); expect(ui.frame()).toContain(`[ ] ${subscription.words.mcp} · ${subscription.words.mcpBlocked}`); // walk A5: its reason
    await armed(ui.frame, t('tui.picker.hint_confirm', {}, locale));
    const reason = policy === 'unknown' ? t('tui.provider.login.policyUnread', {}, locale)
      : t('tui.provider.login.policyBlocked', { policy: 'company-profile-write', layer: 'project' }, locale);
    for (const actor of ['system', 'ai'] as const) {
      await ui.press(`${DOWN}${ENTER}`, 60);
      expect(ui.frame()).toContain(`[${policy === 'allow' ? 'x' : ' '}] ${subscription.words[actor]}`);
      if (policy !== 'allow') expect(ui.frame()).toContain(reason);
      expect(delegated).toEqual([null]); // Choosing a disabled class cannot start a mutation or a widening card.
      console.info('PV-R3 Ink consent', JSON.stringify({ locale, policy, actor, frame: ui.frame() }));
    }
    await ui.press(`\u001B[A\u001B[A${ENTER}`, 60);
    if (policy === 'allow') {
      expect(delegated).toEqual([null]);
      await armed(ui.frame, subscription.words.questionKeys); await ui.press('y', 100); // approve-card-then-assert
      expect(delegated).toEqual([null, ['system', 'ai']]);
    } else expect(delegated).toEqual([null]); // Unchanged Enter preserves the existing person-only connection.
    expect(calls.errors).toEqual([]);
    mounted.pop()!.unmount();
  });


it('the kind\'s own action connects the sign-in already in deckent\'s directory without a CLI sign-in, its shell line says only that; a refused connect leaves the fresh sign-in reachable', async () => {
  const { port } = providerPort();
  for (const refused of [false, true]) {
    let logins = 0; const commands: unknown[] = [];
    const kind = { ...KINDS.kinds[0]!, id: 'fixture-subscription', label: 'Fixture subscription', keyName: null };
    const subscription = providerPanelPort('fixture-project', 'scope', {
      inspectDelegationPermission: async () => ({ layers: ['global', 'project'] as const, decisions: (['global', 'project'] as const).map(layer => ({ layer, decision: 'allow' as const, ruleId: 'company-profile-write' })) }),
      providerConnect: { kinds: [{ id: kind.id, labelKey: kind.label, available: true, endpointDefault: null, endpointEditable: false, keyRequired: false,
        secretName: null, probePath: null, endpointChoices: [], headlessLogin: true }], endpoint: () => ({ ok: false, reason: 'unused' }), probe: async () => { throw new Error('unused'); },
        loginDir: async () => ({ owned: '/fixture/login' }),
        login: async () => { logins++; return { configDir: '/fixture/login', owned: true, exit: 'completed', signedIn: true, authMethod: null, subscriptionType: null }; } },
      connectModel: async (_root, command) => {
        commands.push(command);
        if (refused) throw ErrorRegistry.createError('POLICY_DENIED', { params: { connectPhase: 'before-profile-write' } });
        return { status: 'connected', reference: ref('m', kind.id), models: [], notCarried: [], carriedModels: [],
          cli: { configDir: '/fixture/login', owned: true, delegate: [] }, steps: {}, tariff: 'unmetered' } as unknown as ModelConnectResult;
      } }, {}, 'en', () => 'POLICY_DENIED').subscription!;
    const provider: ProviderWindowPort = { ...port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription };
    const ui = mount(panel('provider', { provider }).element, 140, 40);
    await enterWhenStill(ui, 'Fixture subscription', () => ui.frame().includes(subscription.words.existingAction), 'both sign-in actions loaded');
    expect(ui.frame()).toContain(subscription.words.action); // the new sign-in stays the first action
    await ui.press(DOWN); await ui.press(DOWN); await ui.press(ENTER);
    const question = subscription.words.existingQuestion.replace('{kind}', 'Fixture subscription');
    await until(() => ui.frame().includes(question), 'existing sign-in card');
    const card = ui.frame().replace(/[│\s]+/gu, ' ');
    expect(card).toContain('deckent models connect --connection fixture-subscription --scope scope');
    expect(card).not.toContain('models login'); expect(card).not.toMatch(/may open your browser/iu);
    await armed(ui.frame, subscription.words.existingKeys); await ui.press('y');
    if (refused) await until(() => ui.frame().includes(t('tui.provider.login.notApplied', {}, 'en')), 'refused connect of the existing sign-in');
    else await until(() => ui.frame().includes('Who may use this login now:'), 'consent after connecting the existing sign-in');
    // `deckent models connect --connection <kind>`: deckent's own directory, no `cli.configDir`, and no CLI sign-in.
    expect(logins).toBe(0); expect(commands).toHaveLength(1); expect(commands[0]).not.toHaveProperty('cli');
    if (refused) { // back on the provider list, the fresh sign-in is still the kind's action
      await ui.press(ESC); await until(() => ui.frame().includes('Fixture subscription') && !ui.frame().includes(t('tui.provider.login.notApplied', {}, 'en')), 'provider list again');
      await enterWhenStill(ui, 'Fixture subscription', () => ui.frame().includes('Sign in'), 'fresh sign-in offered again');
    }
    mounted.pop()!.unmount();
  }
});

it('U1 a stored main key opens the existing first-use card without re-entry; only its answer unlocks model binding', async () => {
  const { port, requests } = providerPort();
  let granted = false, grants = 0;
  const provider: ProviderPanelPort = { ...port,
    inspect: async () => ({ ...KINDS, kinds: [{ ...KINDS.kinds[0]!, keyStored: true, grantRequired: !granted,
      modelBlocked: granted ? null : 'SECRET_GRANT_REQUIRED', models: [{ id: 'seed:fixture', label: 'Fixture', detail: '' }] }] }),
    secretGrant: { offer: async () => true, question: name => ({ title: `Grant ${name} to ERP-DEMO?`, lines: [], prompt: 'y/n' }),
      check: async name => { if (!granted) throw ErrorRegistry.createError('SECRET_GRANT_REQUIRED', { params: { name, project: 'ERP-DEMO' } }); },
      grant: async () => { grants++; granted = true; } },
  };
  const { element, calls } = panel('provider', { provider });
  const view = mount(element, 100, 40);
  await settle(80); await view.press(ENTER, 60);
  expect(view.frame()).toContain('Use the stored key in this project');
  await view.press(`${DOWN}${ENTER}`, 80);
  expect(view.frame()).toContain('Grant DECKENT_ANTHROPIC_KEY to ERP-DEMO?');
  expect(grants).toBe(0); expect(requests).toEqual([]);
  await armed(view.frame, 'y/n'); await view.press('y', 100);
  expect(grants).toBe(1); expect(granted).toBe(true); expect(requests).toEqual([]); expect(calls.errors).toEqual([]);
  expect(view.all()).not.toContain(CANARY);
});

it('a blocked model offers its governed repair, writes only after the card, and never pins the model during repair', async () => {
  const fixed: string[] = [];
  const model: ModelPanelView = { ...MODELS, fixApply: 'Apply state change', fixKeep: 'Keep records', choices: [{ ...MODELS.choices[1]!, fixes: [{ id: 'activate', label: 'Turn on' }] }] };
  const { port, pins } = modelPort(model);
  const { element } = panel('model', { model: { ...port, fix: async (choice, action) => { fixed.push(`${choice.reference.modelId}:${action}`); } } });
  const view = mount(element, 80, 35, true);
  await settle(80); await view.press(ENTER); await view.press(ENTER);
  expect(view.frame()).toContain('Apply state change'); expect(fixed).toEqual([]);
  // Owner 108: the apply/keep list is a decision window. Typed text and its Enter call no repair; the next Enter applies it.
  await armed(view.frame, 'choose · Enter confirm');
  await view.press('ok'); await view.press(ENTER, 80);
  expect(fixed).toEqual([]); expect(pins).toEqual([]); expect(view.frame()).toContain('Apply state change');
  await view.press(ENTER); await settle(80);
  expect(fixed).toEqual(['coder:activate']); expect(pins).toEqual([]);
});

it('reloading partly loaded model/provider windows ignores the old generation success and error', async () => {
  for (const kind of ['model', 'provider'] as const) for (const outcome of ['success', 'error'] as const) {
    let finish!: () => void, reject!: (error: unknown) => void, oldSignal: AbortSignal | undefined, inspections = 0;
    const model: ModelPanelView = { ...MODELS, fixApply: 'Apply state change', choices: [{ ...MODELS.choices[1]!, fixes: [{ id: 'activate', label: 'Turn on' }] }] };
    const old = <T,>(value: T, progress?: (view: T) => void | Promise<void>, signal?: AbortSignal) => {
      inspections++; if (inspections > 1) return Promise.resolve({ ...value, title: 'NEW-GENERATION' });
      oldSignal = signal; void progress?.(value);
      return new Promise<T>((resolve, fail) => { finish = () => resolve({ ...value, title: 'OLD-GENERATION' }); reject = fail; });
    };
    const modelSource = modelPort(model), providerSource = providerPort();
    const ports = kind === 'model' ? { model: { ...modelSource.port, inspect: (progress, signal) => old(model, progress, signal), fix: async () => undefined } satisfies ModelPanelPort }
      : { provider: { ...providerSource.port, inspect: (progress, signal) => old(KINDS, progress, signal) } satisfies ProviderPanelPort };
    const window = panel(kind, ports), ui = mount(window.element);
    await until(() => ui.frame().includes(kind === 'model' ? 'coder' : 'Providers'), 'partly loaded window');
    if (kind === 'model') {
      await ui.press(`${ENTER}${ENTER}`); expect(ui.frame()).toContain('Apply state change'); await armed(ui.frame, CONFIRM_KEYS); await ui.press(ENTER);
    } else {
      // Enter the first provider's action list, then back out of its masked key entry to reload.
      await ui.press(`${ENTER}${ENTER}`); await ui.press(ESC);
    }
    await until(() => inspections === 2 && ui.frame().includes('NEW-GENERATION'), 'new inspection');
    expect(oldSignal?.aborted).toBe(true);
    if (outcome === 'success') finish(); else reject(new Error('OLD-ERROR'));
    await settle(80);
    expect(ui.frame()).toContain('NEW-GENERATION'); expect(ui.frame()).not.toContain('OLD-GENERATION');
    expect(window.calls.errors).toEqual([]); expect(window.calls.closed).toBe(0);
    mounted.pop()!.unmount();
  }
});

it('model/provider windows open during startup but a resulting approval waits for readiness', async () => {
  for (const kind of ['model', 'provider'] as const) {
    let ready!: () => void, scans = 0;
    const model = modelPort(MODELS), provider = providerPort(undefined, true);
    const view = mountWorkline({ opening: { ready: new Promise<void>(resolve => { ready = resolve; }), wait: 'OPENING-WAIT' }, pollMs: 60_000,
      streamTurn: async function* () {},
      ledger: { scopeId: 'scope', inspectRun: async () => null, listApprovalPage: async () => { scans++; return { items: [], nextAfter: null }; } },
      panels: { labels: terminalPanelLabels('en'), ports: {
        model: { inspect: model.port.inspect, makeDefault: async () => ({ status: 'approval-pending', lines: [], approvalId: 'approval-7' }) },
        provider: { ...provider.port, inspect: async () => ({ ...KINDS, kinds: [KINDS.kinds[3]!] }) },
      } } });
    mounted.push(view.instance); await settleWorkline(40);
    const before = scans; // The initial background approval watch is independent of opening a decision card.
    const press = async (key: string) => { view.stdin.write(key); await settleWorkline(40); };
    await press(`/${kind}${ENTER}`);
    await until(() => view.stdout.frame.includes(kind === 'model' ? 'Models · scope' : 'Providers'), 'local window before readiness');
    // Every key waits for the step it acts on, and no key is repeated (hosted CI 2026-11-15: three keys 40 ms apart outran the list).
    const ui = { frame: () => view.stdout.frame, press };
    if (kind === 'model') {
      await enterWhenStill(ui, 'Models · scope', () => view.stdout.frame.includes(SCOPE_KEYS), 'armed scope step'); await press(DOWN); await press(ENTER);
    } else {
      await enterWhenStill(ui, 'Providers', () => /Providers › OpenAI API/u.test(view.stdout.frame), 'provider level'); await press(DOWN);
      await enterWhenStill(ui, 'Providers › OpenAI API', () => view.stdout.frame.includes('model to connect'), 'provider models'); await press(ENTER);
      await until(() => view.stdout.frame.includes('Waiting for approval'), 'connection result'); await press(ENTER);
    }
    await until(() => view.stdout.text.includes('OPENING-WAIT'), 'approval waits');
    expect(scans).toBe(before);
    ready(); await until(() => scans > before, 'approval reads after readiness');
    mounted.pop()!.unmount();
  }
});

const SIGN_IN = `https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&code_challenge=${'C'.repeat(43)}&code_challenge_method=S256&state=${'s'.repeat(43)}&originator=deckent&extra=${'x'.repeat(60)}`;
it('108: sign-in typed text blocks letters and Enter with immediate EN/TR words; an arrow restores choosing', async () => {
  const { default: SiwcWindow } = await (await import('#surfaces/core/siwc/index.js')).loadSiwcWindow();
  for (const locale of ['en', 'tr'] as const) {
    const requests: unknown[] = [];
    const view = mount(createElement(SiwcWindow, { port: { locale, connection: 'fixture-plan', execute: async (request: unknown) => { requests.push(request); return { apiTargets: [] }; } } as never,
      onClose: () => {}, onError: error => { throw error; } }));
    await armed(view.frame, t('siwc.card.keys', {}, locale));
    await view.press('/'); expect(view.frame()).toContain(t('terminal.decision.typedText', {}, locale));
    for (const char of 'policy1n jk') await view.press(char);
    await view.press(ENTER); expect(requests).toEqual([]);
    await view.press(DOWN); await view.press(ENTER);
    expect(requests).toEqual([{ operation: 'prepare' }]);
    mounted.pop()!.unmount();
  }
});
it('R23: the ChatGPT window refusal names its own cause and fix (as the CLI and doctor do), and Enter or Esc closes the card', async () => {
  const { loadSiwcWindow } = await import('#surfaces/core/siwc/index.js'), { default: SiwcWindow } = await loadSiwcWindow();
  for (const key of [ENTER, ESC]) {
    let closed = 0; const errors: unknown[] = [];
    const port = { locale: 'en' as const, connection: 'chatgpt-login', execute: async (request: { operation: string }, presentation?: { fallback?: (url: string) => void }) => {
      if (request.operation === 'prepare') return { apiTargets: [{ id: 'metered', reference: ref('metered') }] };
      presentation?.fallback?.(SIGN_IN); await settle(400);
      throw ErrorRegistry.createError('SIWC_STORE_NOT_PERSONAL', { params: { reason: 'unsafe-root', path: '/tmp', mode: '1777', folder: 'parent' } });
    } };
    const view = mount(createElement(SiwcWindow, { port: port as never, onClose: () => { closed++; }, onError: error => { errors.push(error); } }), 100, 40, false, true);
    const keys = t('siwc.card.keys', {}, 'en');
    await armed(view.frame, keys); await view.press(ENTER, 80);
    // The API step: the person moves to the metered target, so the selection points past the refusal card's one choice.
    await armed(view.frame, keys); await view.press(`${DOWN}${ENTER}`, 120);
    // alpha.59 L3: the sign-in link (three times the card's width) is an OSC 8 link on every card row it wraps over, one unbroken raw line in
    // the main screen's scrollback, and Ctrl+Y copies it whole with the card.
    const link = `\u001b]8;;${SIGN_IN}\u0007`;
    expect(view.all().split(link).length - 1).toBeGreaterThanOrEqual(3); expect(view.all().split(`${link}${SIGN_IN}\u001b]8;;\u0007\n`)).toHaveLength(2);
    await view.raw('\u0019', 60); expect(clipboardTexts(view.all()).at(-1)).toContain(`\n${SIGN_IN}`);
    await settle(400);
    expect(view.frame()).toContain('/tmp (mode 1777) can be changed by other users');
    expect(view.frame()).not.toContain('Use your own local store');
    expect((errors[0] as { message?: string }).message).toContain('/tmp (mode 1777)');
    await armed(view.frame, keys); await view.press(key, 80);
    expect(closed).toBe(1);
  }
});

it('A62: delegation follows the selected sign-in choice', async () => {
  const { loadSiwcWindow } = await import('#surfaces/core/siwc/index.js'), { default: SiwcWindow } = await loadSiwcWindow();
  // A62: the four choices retain the existing delegatedUse classes; chat alone is the default.
  for (const [moves, expected] of [[0, []], [1, ['ai', 'system']], [2, ['ai']], [3, ['system']]] as const) {
    const delegated: unknown[] = [];
    const port = { locale: 'en' as const, connection: 'fixture-plan', execute: async (request: { operation: string; delegate?: unknown }) => {
      if (request.operation === 'prepare') return { apiTargets: [] };
      delegated.push(request.delegate); return { state: 'connected' };
    } };
    const ui = mount(createElement(SiwcWindow, { port: port as never, onClose: () => {}, onError: error => { throw error; } }));
    const keys = t('siwc.card.keys', {}, 'en');
    await armed(ui.frame, keys); await ui.press(`${DOWN.repeat(moves)}${ENTER}`, 80);
    await armed(ui.frame, keys); await ui.press(ENTER, 80);
    await until(() => ui.frame().includes(t('siwc.welcome.ready', {}, 'en')), 'connection result');
    expect(delegated).toEqual([expected]);
  }
  let apiChosen = 0, connected = 0;
  const apiWindow = mount(createElement(SiwcWindow, { port: { locale: 'en', connection: 'fixture-plan', execute: async (request: { operation: string }) => {
    if (request.operation === 'prepare') return { apiTargets: [] }; connected++; return {};
  } } as never, onApi: () => { apiChosen++; }, onClose: () => {}, onError: error => { throw error; } }));
  await armed(apiWindow.frame, t('siwc.card.keys', {}, 'en')); await apiWindow.press(ENTER, 80);
  await armed(apiWindow.frame, t('siwc.card.keys', {}, 'en')); await apiWindow.press(`${DOWN}${ENTER}`, 80);
  expect(apiChosen).toBe(1); expect(connected).toBe(0);
});

it('F8: a late refusal keeps the provider alternatives available', async () => {
  // F8: a late refusal returns to the same provider choice, with a cause and a usable alternative, without ending onboarding.
  for (const locale of ['en', 'tr'] as const) {
    const { port: base, requests } = providerPort(); let attempts = 0;
    const provider: ProviderWindowPort = { ...base, prepareKey: async () => ({ grant: false, lines: [] }), inspect: async () => ({ ...KINDS, kinds: [
      { ...KINDS.kinds[0]!, id: 'fixture-plan', label: 'Fixture ChatGPT', keyName: null },
      { ...KINDS.kinds[0]!, id: 'fixture-local', label: 'Fixture local model', keyName: null, keyRequired: false } ] }),
      siwc: { locale, connection: 'fixture-plan', execute: async () => { attempts++;
        throw ErrorRegistry.createError('SIWC_STORE_NOT_PERSONAL', { params: { reason: 'unknown-locality' } }); } } };
    const { calls } = panel('provider', { provider }, locale);
    const later = t('onboarding.session.laterRow', {}, locale);
    const ui = mount(createElement(ProviderPanel, { port: provider, labels: terminalPanelLabels(locale), laterLabel: later,
      push: notices => { calls.notices.push(...notices); }, onClose: () => { calls.closed++; }, onError: error => { calls.errors.push(error); } }));
    // Each Enter waits until its list is drawn and still (enterWhenStill): a second Enter sent as the kind's list first drew was lost on hosted CI.
    await enterWhenStill(ui, 'Fixture ChatGPT', () => ui.frame().includes(t('siwc.card.title', {}, locale)), 'ChatGPT kind');
    await enterWhenStill(ui, t('siwc.card.title', {}, locale), () => ui.frame().includes(t('siwc.card.keys', {}, locale)), 'ChatGPT sign-in card');
    await armed(ui.frame, t('siwc.card.keys', {}, locale)); await ui.press(ENTER, 80);
    await until(() => ui.frame().includes(t('siwc.custody.localDisk', {}, locale).slice(0, 25)), 'refusal with choices');
    expect(calls.closed).toBe(0); expect(calls.errors).toEqual([]);
    expect(ui.frame()).toContain('Fixture local model'); expect(ui.frame()).toContain(later);
    // Walk A5: leaving is the last provider row in words, never "Esc · Later" drawn between two providers.
    expect(ui.frame().indexOf(later)).toBeGreaterThan(ui.frame().indexOf('Fixture local model')); expect(ui.frame()).not.toContain(t('onboarding.session.later', {}, locale));
    const refusedAttempts = attempts;
    await ui.press(ENTER); expect(attempts).toBe(refusedAttempts);
    await ui.press(DOWN); await ui.press(ENTER); await ui.press(ENTER);
    await until(() => ui.frame().includes('Connected: X'), 'local route connected');
    expect(requests).toEqual([{ kind: 'fixture-local', endpoint: null, key: null }]);
    expect(attempts).toBe(refusedAttempts);
  }
});

it('Custody preflight is asynchronous and only a known refusal blocks a provider', async () => {
  let read = 0, custodyStatus: 'refused' | 'ready' | 'failed' = 'refused';
  let complete: ((value: Awaited<ReturnType<NonNullable<ProviderWindowPort['inspectCustody']>>>) => void) | undefined;
  const preflight = providerPanelPort('/fixture', 'scope', {
    providerConnect: { kinds: [{ id: 'fixture-plan', labelKey: 'siwc.card.title', available: true, endpointDefault: null,
      endpointEditable: false, keyRequired: false, secretName: null, probePath: null, endpointChoices: [] }],
      endpoint: () => ({ ok: false, reason: 'unused' }), probe: async () => { throw new Error('must not probe'); } },
    siwc: { connection: 'fixture-plan', execute: async () => { throw new Error('must not sign in'); } },
    inspectSecretStore: async () => {
      read++;
      if (custodyStatus === 'failed') throw new Error('custody read failed');
      return { schemaVersion: 1, backend: 'core.secret-store.encrypted-file@1', writable: true, enumerable: true, status: 'ready', code: null,
        personalCustody: { status: custodyStatus, reason: 'unsafe-root', path: '/tmp', mode: '1777', folder: 'parent' } };
    },
  }, {}, 'en', error => String(error));
  const known = await preflight.inspect();
  expect(read).toBe(0); expect(known.kinds[0]?.blocked).toBeNull();
  const refusal = await preflight.inspectCustody!();
  expect(read).toBe(1); expect(refusal?.reason).toContain('/tmp (mode 1777)');
  const ui = mount(panel('provider', { provider: { ...preflight, inspectCustody: () => new Promise(resolve => { complete = resolve; }) } }).element);
  await until(() => ui.frame().includes('ChatGPT'), 'choices before custody inspection completes');
  expect(ui.frame()).not.toContain('Loading');
  complete!(refusal);
  await until(() => ui.frame().includes('/tmp (mode 1777)'), 'known custody refusal on the row');
  expect(ui.frame()).toContain('[blocked]');
  const stalled = providerPanelPort('/fixture', 'scope', { providerConnect: { kinds: [], endpoint: () => ({ ok: false, reason: 'unused' }),
    probe: async () => { throw new Error('must not probe'); } }, siwc: { connection: 'fixture-plan', execute: async () => { throw new Error('must not sign in'); } },
    inspectSecretStore: () => new Promise(() => undefined) }, {}, 'en', String);
  expect(await stalled.inspectCustody!()).toBeNull();

  custodyStatus = 'failed';
  expect(await preflight.inspectCustody!()).toBeNull();
  custodyStatus = 'ready';
  expect(await preflight.inspectCustody!()).toEqual({ id: 'fixture-plan', reason: null });
});

it('N3-4: custody follows its provider and only the latest affirmative inspection clears its refusal', async () => {
  const [apiKind, , planKind] = KINDS.kinds, reason = '/tmp (mode 1777) can be changed by other users';
  const refusal = { id: planKind!.id, reason }, clear = { id: planKind!.id, reason: null };
  const reads: Array<(result: Awaited<ReturnType<NonNullable<ProviderWindowPort['inspectCustody']>>>) => void> = [];
  const { port } = providerPort();
  const provider: ProviderWindowPort = { ...port, inspect: async () => ({ ...KINDS, kinds: [{ ...planKind!, blocked: null }, apiKind!] }),
    siwc: { locale: 'en', connection: planKind!.id, execute: async () => { throw new Error('must not sign in'); } },
    inspectCustody: () => new Promise(resolve => { reads.push(resolve); }) };
  const { element, calls } = panel('provider', { provider });
  const ui = mount(element);
  await until(() => reads.length === 1 && ui.frame().includes(planKind!.label), 'provider choices and preflight');
  reads[0]!(refusal);
  await until(() => ui.frame().includes(reason), 'refusal on ChatGPT');
  expect(ui.frame()).toMatch(/ChatGPT sign-in .*\[blocked\]/u);
  const apiLabel = t('siwc.card.apiKey', {}, 'en'), apiTitle = t('tui.provider.apiTitle', {}, 'en');
  const openApi = async () => {
    await ui.raw(`${apiLabel}\r`);
    await until(() => ui.frame().includes(apiTitle), 'API provider list');
    expect(ui.frame()).toContain(apiKind!.label);
    expect(ui.frame()).not.toContain(planKind!.label);
    expect(ui.frame()).not.toContain(reason);
  };
  await openApi();
  await ui.press(ESC);
  await until(() => reads.length === 2 && ui.frame().includes(reason), 'return rereads custody and keeps the refusal while waiting');
  reads[1]!(null);
  await settle();
  expect(ui.frame()).toContain(reason);

  await openApi();
  await ui.press(ESC);
  await until(() => reads.length === 3 && ui.frame().includes(reason), 'older preflight pending');
  await openApi();
  await ui.press(ESC);
  await until(() => reads.length === 4 && ui.frame().includes(reason), 'newer preflight pending');
  reads[3]!(clear);
  await until(() => !ui.frame().includes(reason), 'fresh clearance removes the notice');
  expect(ui.frame()).not.toContain('[blocked]');
  reads[2]!(refusal);
  await settle();
  expect(ui.frame()).not.toContain(reason);
  expect(ui.frame()).not.toContain('[blocked]');
  expect(calls.errors).toEqual([]);
});

it('N3-4-R1: the automatic ready read clears a corrected directory refusal and preserves a binding refusal on ChatGPT', async () => {
  const [apiKind, , planKind] = KINDS.kinds, id = planKind!.id;
  for (const [params, notice, remains] of [
    [{ reason: 'unsafe-root', path: '/fixture/private-store', mode: '0755', folder: 'root' }, '/fixture/private-store has mode 0755', false],
    [{ reason: 'binding-changed' }, 'The saved ChatGPT sign-in does not belong', true],
  ] as const) {
    const { port } = providerPort();
    const refreshes: Array<(result: { id: string; reason: null }) => void> = [];
    const operations: string[] = [];
    let reads = 0;
    const provider: ProviderWindowPort = { ...port, inspect: async () => ({ ...KINDS, kinds: [{ ...planKind!, blocked: null }, apiKind!] }),
      inspectCustody: async () => ++reads === 1 ? { id, reason: null } : new Promise(resolve => { refreshes.push(resolve); }),
      siwc: { locale: 'en', connection: id, execute: async ({ operation }) => {
        operations.push(operation);
        if (operation === 'prepare') return { apiTargets: [] };
        throw ErrorRegistry.createError('SIWC_STORE_NOT_PERSONAL', { params });
      } } };
    const ui = mount(createElement(ProviderPanel, { port: provider, labels: terminalPanelLabels('en'),
      push: () => {}, onClose: () => {}, onError: error => { throw error; } }), 120);
    const signIn = terminalPanelLabels('en').provider.actions.signIn, keys = t('siwc.card.keys', {}, 'en');
    await enterWhenStill(ui, planKind!.label, () => ui.frame().includes(signIn), 'ChatGPT action');
    await enterWhenStill(ui, signIn, () => ui.frame().includes(t('siwc.card.title', {}, 'en')), 'ChatGPT sign-in card');
    await armed(ui.frame, keys); await ui.press(ENTER, 80);
    await armed(ui.frame, keys); await ui.press(ENTER, 80);
    await until(() => refreshes.length === 1 && ui.frame().includes(notice), 'operation refusal on the provider list during the automatic read');
    expect(operations).toEqual(['prepare', 'connect']);
    expect(ui.frame()).toMatch(/ChatGPT sign-in .*\[blocked\]/u);
    refreshes[0]!({ id, reason: null });
    await settle(80);
    expect(ui.frame().includes(notice), notice).toBe(remains);
    expect(/ChatGPT sign-in .*\[blocked\]/u.test(ui.frame())).toBe(remains);
  }
});

it('K13: the provider and onboarding subscription window offers the registry methods, Esc starts nothing and device choice preserves the typed command in EN/TR', async () => {
  for (const locale of ['en', 'tr'] as const) {
    const requests: unknown[] = [], kind = { ...KINDS.kinds[0]!, id: 'fixture-subscription', label: 'Fixture subscription', keyName: null };
    const source = providerPanelPort('fixture-project', 'scope', { inspectDelegationPermission: async () => ({ layers: ['global'], decisions: [{ layer: 'global', decision: 'allow', ruleId: 'fixture' }] }), providerConnect: {
      kinds: [{ id: kind.id, labelKey: 'tui.provider.kind.codexCli', available: true, endpointDefault: null, endpointEditable: false, keyRequired: false,
        secretName: null, probePath: null, endpointChoices: [], headlessLogin: true, terminalTextChat: true, connectFamily: 'fixture-jsonl', pull: 'available' }],
      endpoint: () => ({ ok: false, reason: 'unused' }), probe: async () => { throw new Error('unused'); },
      loginMethods: () => ['browser', 'device-auth'], loginDir: async () => ({ owned: '/fixture/login' }),
      login: async command => { requests.push(command); return { configDir: '/fixture/login', owned: true, exit: 'completed', signedIn: true, authMethod: null, subscriptionType: null }; } },
      connectModel: async () => ({ schemaVersion: 1, operation: 'models.connect', commandId: 'fixture', scopeId: 'scope', connection: kind.id, status: 'connected',
        reference: ref('fixture', kind.id), carriedModels: [], notCarried: [], steps: { catalog: 'present', declaration: 'skipped', profile: 'written', activation: 'present', carried: 0 }, tariff: 'unmetered', keyStored: null, credentialRef: null,
        cli: { configDir: '/fixture/login', owned: true, delegate: [] } }) as never }, {}, locale, () => 'REFUSED');
    const { port } = providerPort(), subscription = source.subscription!;
    const ui = mount(panel('provider', { provider: { ...port, subscription, inspect: async () => ({ ...KINDS, kinds: [kind] }) } as ProviderWindowPort }, locale).element);
    const signIn = subscription.words.action.replace('…', '');
    await enterWhenStill(ui, kind.label, () => ui.frame().includes(signIn), 'subscription action');
    await enterWhenStill(ui, signIn, () => ui.frame().includes(subscription.words.dirTitle), 'login directory'); await ui.press(ENTER);
    await until(() => ui.frame().includes(subscription.words.methodTitle!), 'method choice');
    expect(ui.frame()).toContain(locale === 'en' ? 'Sign in with a device code' : 'Cihaz kodu ile giriş');
    await ui.press(ESC); expect(requests).toEqual([]);
    await until(() => ui.frame().includes(subscription.words.dirTitle), 'directory after Esc'); await ui.press(ENTER);
    await until(() => ui.frame().includes(subscription.words.methodTitle!), 'method choice reopened'); await ui.press(DOWN + ENTER);
    await until(() => requests.length === 1, 'one explicit sign-in');
    expect(requests).toEqual([{ connection: kind.id, loginMethod: 'device-auth' }]);
    await until(() => ui.frame().includes(subscription.words.configPolicy), 'consent still required');
  }
});

it('R2a: /model pins an unverified (unknown) subscription model; its first turn verifies the tools', async () => {
  const view = { ...MODELS, choices: [MODELS.choices[0]!] }, model = modelPort(view), { port: base } = providerPort();
  const unknown = async () => ({ state: 'unknown', reason: 'NATIVE_AGENT_CAPABILITY_UNSEALED' }) as const;
  const provider: ProviderWindowPort = { ...base, locale: 'en', subscriptionReadiness: { recognizes: () => true, inspect: unknown, inspectMany: async (_surface, refs) => Promise.all(refs.map(unknown)) } };
  const { element, calls } = panel('model', { model: { ...model.port, provider } }), ui = mount(element);
  await until(() => ui.frame().includes(t('headless.agent.unknown.sealed', {}, 'en').slice(0, 25)), 'unknown prerequisites displayed');
  await ui.press(ENTER); await armed(ui.frame, SCOPE_KEYS); await ui.press(ENTER);
  await until(() => model.pins.length > 0, 'unknown model pinned');
  expect(calls.errors).toEqual([]);
});

it('K13: /model rechecks subscription readiness at confirmation and does not pin after capability revocation', async () => {
  const view = { ...MODELS, choices: [MODELS.choices[0]!] }, model = modelPort(view), { port: base } = providerPort();
  let ready = true;
  const inspect: NonNullable<ProviderWindowPort['subscriptionReadiness']>['inspect'] = async () => ready ? { state: 'ready', execution: { schemaVersion: 1, capability: 'NativeAgentExecution', executable: '/fixture/cli', cliVersion: '1.2.3',
    profileDigest: 'a'.repeat(64), flagSetDigest: 'b'.repeat(64), ownerUid: 1000 } } : { state: 'unavailable', reason: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' };
  const provider: ProviderWindowPort = { ...base, locale: 'en', subscriptionReadiness: { recognizes: () => true, inspect, inspectMany: async (_surface, refs) => Promise.all(refs.map(inspect)) } };
  const { element, calls } = panel('model', { model: { ...model.port, provider } }), ui = mount(element);
  await until(() => ui.frame().includes(t('headless.agent.readiness.ready', {}, 'en').slice(0, 25)), 'ready prerequisites displayed');
  ready = false;
  await ui.press(ENTER); await armed(ui.frame, SCOPE_KEYS); await ui.press(ENTER);
  await until(() => calls.errors.length > 0, 'revocation reported');
  expect(model.pins).toEqual([]);
  expect(calls.errors[0]).toMatchObject({ code: 'TERMINAL_MODEL_SWITCH_REFUSED' });
});


it('shows pending model/provider names before slow checks; Enter cannot use a pending row, and closed windows ignore late results', async () => {
  const { port, pins } = modelPort(MODELS);
  let finish: ((view: ModelPanelView) => void) | undefined;
  const checking = t('tui.model.checking', {}, 'en');
  port.inspect = progress => { progress?.({ ...MODELS, choices: MODELS.choices.map(row => ({ ...row, detail: checking, blocked: checking })) });
    return new Promise(resolve => { finish = resolve; }); };
  const model = panel('model', { model: port }), ui = mount(model.element);
  await until(() => ui.frame().includes(checking) && ui.frame().includes('chat'), 'pending model names');
  await ui.press(ENTER); expect(pins).toEqual([]); expect(model.calls.closed).toBe(0);
  finish!({ ...MODELS, choices: [MODELS.choices[0]!, ...MODELS.choices.slice(1).map(row => ({ ...row, blocked: checking, detail: checking }))] });
  await until(() => ui.frame().includes('ready'), 'only checked model becomes ready');
  await ui.press(`${DOWN}${ENTER}`); expect(pins).toEqual([]);
  await ui.press(ESC); expect(model.calls.closed).toBe(1);
  let resolveProvider: ((view: ProviderPanelView) => void) | undefined;
  const original = providerPort();
  const provider: ProviderPanelPort = { ...original.port, inspect: progress => {
    progress?.({ ...KINDS, kinds: KINDS.kinds.map(kind => ({ ...kind, blocked: checking, detail: checking })) });
    return new Promise(resolve => { resolveProvider = resolve; });
  } };
  const window = panel('provider', { provider }), providerUi = mount(window.element);
  await until(() => providerUi.frame().includes(checking), 'pending provider names');
  await providerUi.press(ENTER); expect(window.calls.closed).toBe(0);
  await providerUi.press(ESC); expect(window.calls.closed).toBe(1);
  mounted.pop()!.unmount();
  resolveProvider!(KINDS); await settle(); expect(window.calls.errors).toEqual([]);
});
