import { Text } from 'ink';
import { createElement, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { ModelConnectResult } from '#domain/index.js';
import { ErrorRegistry, snapshotKnownSecrets, t } from '#platform/index.js';
import { type ModelPanelPort } from '#surfaces/core/terminal-panels/index.js';
import { providerPanelPort, type ProviderWindowPort } from '#surfaces/core/terminal-provider/index.js';
import { HumanTextContext } from '#surfaces/core/terminal-render-ink/index.js';
import { DECISION_ARM_DEFAULT, DECISION_REPEAT_MS, FullscreenWorkline, QuickEscapeContext, WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { until } from '../support/workline-harness.js';
import { settle, ESC, enterWhenStill, armed, mount, panel, ref, MODELS, modelPort, KINDS, providerPort, inspectDelegationPermission, DOWN, ENTER, stillFrame } from '../support/provider-panel-harness.js';

describe('connecting a provider without dead ends', () => {
  it('a typed address survives an Enter that confirms nothing, and is offered again under "a new address"', async () => {
    const { port, requests } = providerPort();
    const provider = { ...port, prepareKey: async () => ({ lines: [{ label: '', text: 'CONSENT' }], grant: false }) };
    const view = mount(panel('provider', { provider }).element, 100, 40), typed = 'http://127.0.0.1:18477';
    await settle(80);
    await view.press(`${DOWN}${ENTER}${ENTER}${DOWN}${DOWN}${ENTER}`, 60);
    await view.press(`${typed}${ENTER}`, 60);
    await armed(view.frame, 'y use it'); await view.press('y', 80);
    expect(view.frame()).toContain('Use an API key?');
    await armed(view.frame, 'n without key'); await view.press(ENTER, 80);
    expect(view.frame()).toContain(`Local server · A new address…`); expect(view.frame()).toContain(typed);
    expect(requests).toEqual([]);
    await view.press(ESC, 60); await view.press(`${DOWN}${DOWN}${ENTER}`, 60);
    expect(view.frame()).toContain(typed);
    // The key's own consent goes back the same way.
    await view.press(ENTER, 60); await armed(view.frame, 'y use it'); await view.press('y', 80);
    await armed(view.frame, 'n without key'); await view.press('y', 80);
    await until(() => view.frame().includes('CONSENT'), 'key consent');
    await armed(view.frame, 'y use it'); await view.press(ENTER, 80);
    expect(view.frame()).toContain(typed); expect(requests).toEqual([]);
  }, 90_000);

  it('an address typed straight into the address list goes on to the address field instead of a list with no rows', async () => {
    const { port, requests } = providerPort(), view = mount(panel('provider', { provider: port }).element, 100, 40), typed = 'http://127.0.0.1:18478';
    await settle(80);
    await view.press(`${DOWN}${ENTER}${ENTER}`, 60);
    await until(() => view.frame().includes('A new address…'), 'the address list');
    await view.press(typed, 60); await view.press(ENTER, 60);
    expect(view.frame()).toContain('Local server · A new address…'); expect(view.frame()).toContain(typed);
    await view.press(ENTER, 60); await armed(view.frame, 'y use it');
    expect(requests).toEqual([]);
  }, 60_000);

  it("the notes about connected models stay with the list and never hold back an action of one provider", async () => {
    const { port } = providerPort(), notes = Array.from({ length: 12 }, (_, index) => `NOTE ${index}`);
    const view = mount(panel('provider', { provider: { ...port, inspect: async () => ({ ...KINDS, notes }) } }).element, 100, 30);
    await until(() => view.frame().includes('NOTE 0'), 'the notes of the list');
    await stillFrame(view.frame);
    await view.press(`${DOWN}${ENTER}`, 80);
    expect(view.frame()).not.toContain('NOTE 0');
    // An Enter on a list that is still being drawn does not choose, so this one waits for the actions to stand still.
    await enterWhenStill(view, 'Local server', () => view.frame().includes('A new address…'), 'the address list');
  }, 60_000);

  const signInPort = (loginProgram?: () => Promise<{ name: string; problem: Error | null }>) => {
    const logins: string[] = [], kind = { ...KINDS.kinds[0]!, id: 'fixture-subscription', label: 'Fixture subscription', keyName: null };
    const subscription = (locale: 'en' | 'tr') => providerPanelPort('fixture-project', 'scope', { inspectDelegationPermission: inspectDelegationPermission('allow'), providerConnect: {
      kinds: [{ id: kind.id, labelKey: kind.label, available: true, endpointDefault: null, endpointEditable: false, keyRequired: false,
        secretName: null, probePath: null, endpointChoices: [], headlessLogin: true }], endpoint: () => ({ ok: false, reason: 'unused' }),
      probe: async () => { throw new Error('unused'); }, loginDir: async () => ({ owned: '/home/person/.local/state/deckent/headless-logins/fixture' }),
      ...(loginProgram ? { loginProgram } : {}),
      login: async () => { logins.push('login'); return { configDir: '/fixture/login', owned: true, exit: 'completed', signedIn: true, authMethod: null, subscriptionType: null }; } },
      connectModel: async (_root, command) => ({ status: 'connected', reference: ref('m', kind.id), models: [], notCarried: [], carriedModels: [],
        cli: { configDir: '/fixture/login', owned: true, delegate: command.delegate ?? ['ai'] }, steps: {}, tariff: 'unmetered' }) as unknown as ModelConnectResult },
      {}, locale, error => ErrorRegistry.describe(error, locale)?.message ?? 'ERR').subscription!;
    return { logins, kind, subscription };
  };
  for (const locale of ['en', 'tr'] as const) it(`a subscription whose program is missing says what to install and tries again in place (${locale})`, async () => {
    let missing = true;
    const { kind, subscription, logins } = signInPort(async () => ({ name: 'codex',
      problem: missing ? ErrorRegistry.createError('HEADLESS_CLI_UNAVAILABLE', { params: { check: 'path-search-empty', bound: 64 } }) : null }));
    const port = subscription(locale), provider: ProviderWindowPort = { ...providerPort().port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription: port };
    const ui = mount(panel('provider', { provider }, locale).element, 100, 30), action = port.words.action.replace('…', '');
    await enterWhenStill(ui, kind.label, () => ui.frame().includes(action), 'subscription actions');
    await enterWhenStill(ui, action, () => ui.frame().includes('codex --version'), 'the missing program and its next step');
    expect(ui.frame()).toContain(locale === 'tr' ? 'kurun' : 'Install'); expect(logins).toEqual([]);
    missing = false;
    await armed(ui.frame, port.words.retryKeys); await ui.press('y', 80);
    await until(() => ui.frame().includes(port.words.dirTitle), 'the sign-in directory after a retry');
  }, 60_000);

  for (const locale of ['en', 'tr'] as const) it(`the sign-in and consent texts are whole at 80x24, so one Enter answers each (${locale})`, async () => {
    const { kind, subscription, logins } = signInPort();
    const port = subscription(locale), provider: ProviderWindowPort = { ...providerPort().port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription: port };
    const ui = mount(panel('provider', { provider }, locale).element, 80, 24), action = port.words.action.replace('…', '');
    const flat = () => ui.frame().replace(/[│\s]+/gu, ' ');
    await enterWhenStill(ui, kind.label, () => ui.frame().includes(action), 'subscription actions');
    await enterWhenStill(ui, action, () => ui.frame().includes(port.words.dirTitle), 'the sign-in directory');
    expect(flat()).toContain(t('tui.provider.login.what', { kind: kind.id }, locale)); expect(flat()).toContain('models connect --connection fixture-subscription --scope scope');
    await ui.press(ENTER, 60);
    await until(() => logins.length === 1, 'one Enter starts the sign-in');
    await until(() => ui.frame().includes(port.words.ai.slice(0, 20)), 'the consent card');
    expect(flat()).toContain(port.words.aiShared); expect(flat()).toContain(port.words.configPolicy);
  }, 60_000);

  it.each([[80, 24], [100, 30]] as const)('inside the full window at %sx%s the sign-in and consent texts are whole too, and the frame never outgrows the screen', async (columns, rows) => {
    const { kind, subscription, logins } = signInPort(), port = subscription('tr');
    const provider: ProviderWindowPort = { ...providerPort().port, inspect: async () => ({ ...KINDS, kinds: [kind] }), subscription: port };
    const row = (text: string) => createElement(Text, null, text);
    const ui = mount(createElement(FullscreenWorkline, { viewport: row('CHAT'), above: panel('provider', { provider }, 'tr').element, bar: row('BAR'), info: row('INFO') }), columns, rows), action = port.words.action.replace('…', '');
    const flat = () => ui.frame().replace(/[│\s]+/gu, ' ');
    await enterWhenStill(ui, kind.label, () => ui.frame().includes(action), 'subscription actions');
    await enterWhenStill(ui, action, () => ui.frame().includes(port.words.dirTitle), 'the sign-in directory');
    expect(flat()).toContain('models connect --connection fixture-subscription --scope scope'); expect(ui.frame().split('\n').length).toBeLessThanOrEqual(rows);
    await ui.press(ENTER, 60); await until(() => logins.length === 1, 'one Enter starts the sign-in');
    await until(() => ui.frame().includes(port.words.ai.slice(0, 20)), 'the consent card');
    expect(flat()).toContain(port.words.configPolicy); expect(ui.frame()).toContain('INFO'); expect(ui.frame().split('\n').length).toBeLessThanOrEqual(rows);
  }, 60_000);

  for (const [locale, settled] of [['en', false], ['tr', true]] as const) it(`a connected model is used now with one choice, through /model's own preparation, and only a connection that left work keeps its summary (${locale})`, async () => {
    const { port } = providerPort(), models = modelPort(MODELS), prepared: string[] = [];
    const provider: ProviderWindowPort = { ...port, locale, connectModel: async () => ({ connected: true, settled, title: 'CONNECTED', summary: 'SUMMARY', approvalId: null, models: [ref('coder'), ref('fast')],
      lines: [...Array.from({ length: 14 }, (_, index) => ({ label: 'Step', text: `written ${index}` })), { label: t('tui.provider.model.field.spend', {}, locale), text: 'SPENDING-RULE' }] }) };
    const model: ModelPanelPort = { ...models.port, prepare: async choice => { prepared.push(choice.reference.modelId); } };
    const { element, calls } = panel('provider', { provider, model }, locale), view = mount(element, 100, 30), use = t('tui.provider.use.now', { model: 'fast' }, locale);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60);
    await until(() => view.frame().includes(terminalPanelLabels(locale).provider.actions.model), 'the kind actions');
    await view.press(`${DOWN}${ENTER}`, 60); await view.press(ENTER, 60);
    await until(() => view.frame().includes(use), 'the use-now choice'); // the inactive model is never the one offered
    // What using it costs is in view at once; the record of what was written stays below it and holds nothing back.
    expect(view.frame()).toContain('CONNECTED'); expect(view.frame()).toContain('SPENDING-RULE'); expect(models.pins).toEqual([]);
    await settle(DECISION_REPEAT_MS + 60); // a person's own press, after the one that connected
    await view.press(ENTER, 80);
    await until(() => calls.closed === 1, 'the window closes');
    expect(prepared).toEqual(['fast']); expect(models.pins).toEqual(['fast']);
    expect(calls.notices.map(row => row.text)).toEqual([...(settled ? [] : ['SUMMARY']), terminalPanelLabels(locale).model.pinned.replace('{model}', 'fast').replace('{provider}', 'local-openai')]);
  }, 60_000);

  it('a connection that names no spending is read to its end first, and never asks for a taller window at 80x24', async () => {
    const { port } = providerPort(), models = modelPort(MODELS), use = t('tui.provider.use.now', { model: 'fast' }, 'en');
    const provider: ProviderWindowPort = { ...port, connectModel: async () => ({ connected: true, title: 'CONNECTED', summary: 'SUMMARY', approvalId: null, models: [ref('fast')],
      lines: [{ label: 'Model', text: 'long words '.repeat(90) }, { label: 'Not carried', text: 'LAST-WARNING', tone: 'warning' }] }) };
    const { element, calls } = panel('provider', { provider, model: models.port }), view = mount(element, 80, 24);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60); await view.press(`${DOWN}${ENTER}`, 60); await view.press(ENTER, 60);
    await until(() => view.frame().includes(use), 'the use-now choice instead of a request for a taller window');
    await view.press(ENTER, 80); expect(models.pins).toEqual([]);
    for (let page = 0; page < 20 && calls.closed === 0; page++) await view.press(ENTER, DECISION_REPEAT_MS + 60); // separate presses, not a held key
    expect(view.all()).toContain('LAST-WARNING'); expect(models.pins).toEqual(['fast']);
  }, 60_000);

  it('offers the model the project already uses before an older one of the same connection', async () => {
    const { port } = providerPort(), models = modelPort(MODELS);
    const provider: ProviderWindowPort = { ...port, connectModel: async () => ({ connected: true, title: 'CONNECTED', summary: 'SUMMARY', approvalId: null, models: [ref('fast'), ref('chat')], lines: [] }) };
    const { element } = panel('provider', { provider, model: models.port }), view = mount(element);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60); await view.press(`${DOWN}${ENTER}`, 60); await view.press(ENTER, 60);
    await until(() => view.frame().includes(t('tui.provider.use.now', { model: 'chat' }, 'en')), 'the project default is the one offered');
  }, 60_000);

  const offered = async (over: { model?: Partial<ModelPanelPort>; text?: string; wrap?: (node: ReactElement) => ReactElement } = {}) => {
    const models = modelPort(MODELS), use = t('tui.provider.use.now', { model: 'fast' }, 'en');
    const provider: ProviderWindowPort = { ...providerPort().port, connectModel: async () => ({ connected: true, title: 'CONNECTED', summary: 'PARTLY-CONNECTED', approvalId: null, models: [ref('fast')],
      lines: [{ label: t('tui.provider.model.field.spend', {}, 'en'), text: over.text ?? 'SPENDING-RULE' }] }) };
    const { element, calls } = panel('provider', { provider, model: { ...models.port, ...over.model } }), view = mount(over.wrap ? over.wrap(element) : element);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60); await view.press(`${DOWN}${ENTER}`, 60); await view.press(ENTER, 0);
    return { view, calls, models, use };
  };

  it.each([0, 300, 500, 700, 1000])('an Enter held since the step before never chooses "use it now", its first repeat after %s ms; the next separate press does', async delay => {
    const { view, calls, models, use } = await offered();
    await settle(delay);
    for (let held = 0; held < 30; held++) await view.raw(ENTER, 30);
    expect(view.frame()).toContain(use); expect(models.pins).toEqual([]); expect(calls.closed).toBe(0);
    await settle(DECISION_REPEAT_MS + 100); await view.press(ENTER, 80);
    await until(() => calls.closed === 1, 'one press uses the model'); expect(models.pins).toEqual(['fast']);
  }, 60_000);

  it('"use it now" is an open decision for a lone Escape on a slow link', async () => {
    let quick: (() => boolean) | null = null;
    const { view, use } = await offered({ wrap: node => createElement(QuickEscapeContext.Provider, { value: allowed => { quick = allowed; return () => undefined; } }, createElement(WindowStackProvider, { children: node })) });
    await until(() => view.frame().includes(use), 'the choice'); await settle(40); expect(quick!()).toBe(false);
  }, 60_000);

  it('the result above "use it now" hides a known secret as the result window does', async () => {
    const secret = 'KNOWN-canary-7f3a91c2', known = snapshotKnownSecrets([{ name: 'CONNECT_TEST', value: secret }]);
    const { view, use } = await offered({ text: `http://127.0.0.1/${secret}/v1`, wrap: node => createElement(HumanTextContext.Provider, { value: known }, node) });
    await until(() => view.frame().includes(use), 'the choice'); expect(view.all()).not.toContain(secret);
  }, 60_000);

  it('Esc leaves while the new model is looked up or prepared; nothing is chosen later and the connection stays said', async () => {
    const looking = Promise.withResolvers<typeof MODELS>(), first = await offered({ model: { inspect: () => looking.promise } });
    await settle(60); await first.view.press(ESC, 80); expect(first.view.frame()).toContain('CONNECTED');
    looking.resolve(MODELS); await settle(80); expect(first.view.frame()).not.toContain(first.use);
    const preparing = Promise.withResolvers<void>(), second = await offered({ model: { prepare: () => preparing.promise } });
    await until(() => second.view.frame().includes(second.use), 'the choice'); await settle(DECISION_REPEAT_MS + 100); await second.view.press(ENTER, 80); await second.view.press(ESC, 80);
    expect(second.calls.closed).toBe(1); preparing.resolve(); await settle(80);
    expect(second.models.pins).toEqual([]); expect(second.calls.notices.map(row => row.text)).toEqual(['PARTLY-CONNECTED']);
  }, 60_000);

  it('later keeps the session model and says how to choose', async () => {
    const { port } = providerPort(), models = modelPort(MODELS);
    const provider: ProviderWindowPort = { ...port, connectModel: async () => ({ connected: true, title: 'CONNECTED', lines: [], summary: 'SUMMARY', approvalId: null, models: [ref('fast')] }) };
    const { element, calls } = panel('provider', { provider, model: models.port }), view = mount(element, 100, 40);
    await settle(80);
    await view.press(`${DOWN}${DOWN}${DOWN}${ENTER}`, 60); await view.press(`${DOWN}${ENTER}`, 60); await view.press(ENTER, 60);
    await until(() => view.frame().includes(t('tui.provider.use.now', { model: 'fast' }, 'en')), 'the use-now choice'); await settle(DECISION_ARM_DEFAULT + 60);
    await view.press(ESC, 80);
    expect(models.pins).toEqual([]); expect(calls.closed).toBe(1); expect(calls.notices.map(row => row.text)).toEqual(['SUMMARY']);
  }, 60_000);
});
