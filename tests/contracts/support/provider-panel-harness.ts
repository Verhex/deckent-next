import { PassThrough, Writable } from 'node:stream';
import { createElement, type ReactElement } from 'react';
import { render } from 'ink';
import { afterEach, expect } from 'vitest';
import { t } from '#platform/index.js';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { resolveRenderGlyphs, RenderGlyphsContext } from '#surfaces/core/terminal-render-ink/index.js';
import { CardLetterDelay, CardCopyContext, DECISION_ARM_DEFAULT, DECISION_DRAWN_MS, DECISION_REPEAT_MS, DecisionArmLabelsContext, PointerContext, WindowStackProvider, type PointerEvent } from '#surfaces/core/terminal-window/index.js';
import { streamCardCopy } from '#surfaces/core/terminal-host/index.js';
import { cardCopyLabels, decisionArmLabels } from '#surfaces/core/cli-human/index.js';
import { type ConfigPanelOutcome, type ModelPanelChoice, type ModelPanelPort, type ModelPanelView, type PanelNotice, type ProviderConnectRequest, type ProviderPanelPort, type ProviderPanelView } from '#surfaces/core/terminal-panels/index.js';
import { SettingsPanel } from '#surfaces/core/terminal-provider/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';

/** The mounted /model and /provider windows with fixture ports, shared by their contract tests. */
export class Screen extends Writable {
  frame = ''; all = '';
  readonly isTTY = true;
  constructor(readonly columns: number, readonly rows: number) { super(); }
  // G2-3: a decision window turns bracketed paste on and off around its frames; that mode switch is not a frame.
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString('utf8'); if (/^(?:\u001b\[\?2004[hl])+$/u.test(text)) { done(); return; } this.frame = text; this.all += this.frame; done(); } // eslint-disable-line no-control-regex
}
export const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
export const ESC = '\u001B', DOWN = '\u001B[B', ENTER = '\r';
/** G2-3: a panel question is a decision window — it counts keys once its key hints show after the quiet arming period (arming.ts). */
/**
 * One Enter on a list row, never a repeat (Astra 3140: a second Enter could act on the level the first one opened). Hosted CI 2026-11-15
 * (run 43689872264, three attempts) lost such an Enter when it was sent the moment the list's first rows were drawn; the cause is not
 * established (a key written in the same tick as a list's first frame is NOT lost: measured). The provider list keeps loading after its
 * first frame (budget, cache and custody rows), so: wait until the window shows `ready` and has stopped changing, press once, then only
 * observe. A timeout reports the screen, so the next red says what was on it.
 */
export async function enterWhenStill(ui: { frame(): string; press(keys: string, ms?: number): Promise<void> }, ready: string, shows: () => boolean, label: string, samples = 400) {
  let still = 0;
  for (let sample = 0, last = ''; sample < samples && still < 8; sample++) { await settle(25); const now = ui.frame(); still = now === last && now.includes(ready) ? still + 1 : 0; last = now; }
  // Bounded (Astra 3142): a level that never shows `ready`, or never stops changing, ends here with no key sent.
  if (still < 8) throw new Error(`no Enter sent for ${label}: "${ready}" not shown and still; screen:\n${ui.frame().slice(-1800)}`);
  await ui.press(ENTER);
  for (let waited = 0; waited < 500 && !shows(); waited++) await settle(10);
  if (!shows()) throw new Error(`timed out waiting for ${label}; screen:\n${ui.frame().slice(-1800)}`);
}
/** A late redraw after the clock moved would rightly restart the reading time, so a slow host settles first. */
export async function stillFrame(frame: () => string) {
  for (let still = 0, last = frame(), sample = 0; still < 4 && sample < 200; sample++) { await settle(25); const now = frame(); still = now === last ? still + 1 : 0; last = now; }
}
export async function armed(frame: () => string, hint: string) {
  await settle(Math.max(DECISION_ARM_DEFAULT, DECISION_REPEAT_MS) + 80); // armed, and a separate press after an earlier yes
  for (let tries = 0; tries < 50 && !frame().includes(hint); tries++) await settle(20);
  expect(frame()).toContain(hint);
}
export const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });
export function splitKeys(keys: string): string[] {
  const out: string[] = [];
  for (let index = 0; index < keys.length; index++) {
    if (keys[index] === ESC && keys[index + 1] === '[') { const end = keys.slice(index + 2).search(/[A-Z~]/u); out.push(keys.slice(index, index + 3 + end)); index += 2 + end; }
    else out.push(keys[index]!);
  }
  return out;
}
/** `copy`: the cards take Ctrl+Y through the host's clipboard writer on this screen (as the Workline, a CLI card and onboarding provide it)
 * and a full window's left-button pointer (`pointer` sends one event). */
export function mount(node: ReactElement, columns = 100, rows = 40, ascii = false, copy = false, letterMs = 10) {
  const stdout = new Screen(columns, rows);
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const listeners = new Set<(event: PointerEvent) => void>();
  const pointerSource = { pointer: { subscribe: (listener: (event: PointerEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } }, copy: () => undefined };
  const stack = createElement(DecisionArmLabelsContext.Provider, { value: decisionArmLabels('en') }, createElement(PointerContext.Provider, { value: copy ? pointerSource : null }, createElement(WindowStackProvider, null, node)));
  const tree = createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'),
    children: createElement(RenderGlyphsContext.Provider, { value: resolveRenderGlyphs(ascii) }, copy ? createElement(CardCopyContext.Provider, { value: streamCardCopy(stdout, cardCopyLabels('en'), {}) }, stack) : stack) });
  mounted.push(render(createElement(CardLetterDelay.Provider, { value: letterMs }, tree), { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false }));
  return { frame: () => stdout.frame, all: () => stdout.all,
    pointer: async (kind: PointerEvent['kind'], column: number, row: number) => { for (const listener of listeners) listener({ kind, column, row }); await settle(30); }, press: async (keys: string, ms?: number) => { for (const key of splitKeys(keys)) {
      // A deliberate Enter follows the rendered selection. Raw input tests keep their original timing.
      if (key === ENTER) await settle(DECISION_DRAWN_MS + 40);
      stdin.write(key); await settle(10);
    } await settle(ms); },
    /** One stdin chunk, as a terminal sends a modified or coalesced key. */
    raw: async (keys: string, ms?: number) => { stdin.write(keys); await settle(ms); } };
}
export type Calls = { notices: PanelNotice[]; errors: unknown[]; closed: number; approvals: string[] };
export function panel(kind: 'model' | 'provider', ports: Parameters<typeof SettingsPanel>[0]['ports'], locale: 'en' | 'tr' = 'en') {
  const calls: Calls = { notices: [], errors: [], closed: 0, approvals: [] };
  const element = createElement(SettingsPanel, { kind, ports, labels: terminalPanelLabels(locale), push: notices => { calls.notices.push(...notices); },
    onError: error => { calls.errors.push(error); }, errorText: error => `ERR:${String((error as { code?: unknown })?.code)}`,
    openApproval: id => { calls.approvals.push(id); }, onClose: () => { calls.closed++; } });
  return { element, calls };
}

export const ref = (modelId: string, providerId = 'local-openai') => ({ providerId, providerVersion: 1, modelId, modelVersion: 1 });
export const MODELS: ModelPanelView = { title: 'Models · scope', notes: [], defaultBlocked: null, choices: [
  { reference: ref('chat'), label: 'chat', detail: 'ready', group: 'local-openai', blocked: null, configured: true, exact: 'EXACT-chat', command: null },
  { reference: ref('coder'), label: 'coder', detail: 'cannot be chosen now', group: 'local-openai', exact: 'EXACT-coder', command: 'deckent models activate --model coder',
    blocked: 'NOT-ACTIVE deckent models activate --scope scope', configured: false },
  { reference: ref('fast'), label: 'fast', detail: 'ready', group: 'local-openai', blocked: null, configured: false, exact: 'EXACT-fast', command: null }] };
export function modelPort(view: ModelPanelView, makeDefault?: (choice: ModelPanelChoice) => Promise<ConfigPanelOutcome>) {
  const pins: string[] = [];
  let pinned: ModelPanelChoice['reference'] | null = null;
  const port: ModelPanelPort = { inspect: async () => view, pinned: () => pinned, pin: choice => { pins.push(choice.reference.modelId); pinned = choice.reference; },
    ...(makeDefault ? { makeDefault } : {}) };
  return { port, pins };
}

export const KINDS: ProviderPanelView = { title: 'Providers', notes: [], kinds: [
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
export function providerPort(outcome: { stored: boolean; check: string } = { stored: true, check: 'The provider accepted the key.' }, pending = false) {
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

export const inspectDelegationPermission = (policy: 'allow' | 'deny' | 'refused' | 'unknown') => async () => policy === 'unknown' ? null : {
  layers: ['global', 'project'] as const, decisions: (['global', 'project'] as const).map(layer => ({
    layer, decision: layer === 'project' ? policy : 'allow' as const, ruleId: 'company-profile-write' })) };
