import { createServer, type Server } from 'node:https';
import { createServer as createProbe } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelReference } from '#domain/index.js';
import * as witnessAdapters from '#adapters/index.js';
import { personMarkersUnset } from '../support/person-env.js';
import { PROVIDER_CONNECT_REGISTRY, parseProviderConnectRegistry } from '#adapters/index.js';
import { connectConfiguredModel, inspectConfiguredModelReadiness, planConfiguredProfileCache, prepareConfiguredModelSwitch } from '#composition/core/model-connect/index.js';
import { inspectDeclaredModels, inspectModelBinding } from '#composition/core/provider-catalog/index.js';
import { inspectConfiguredInvocableModels } from '#composition/core/model-invocation/index.js';
import { inspectConfiguredModelActivation } from '#composition/core/model-activation/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { assertTerminalChatReady, describeTerminalChat } from '#composition/core/terminal-chat/index.js';
import { cachePanelPort, modelPanelSource } from '#surfaces/core/cli-terminal/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { streamTerminalAgentTurn } from '#surfaces/core/terminal-turn/index.js';
import { clearConfigCache, t } from '#platform/index.js';
import { me, runtime } from '../support/chat-turn-harness.js';
import { mountWorkline, settle, until } from '../support/workline-harness.js';
import { createLocalTls } from '../../fixtures/local-tls.js';
import { grantFixtureSecrets } from '../../fixtures/project-grant.js';

const ENTER = '\r', DOWN = '\u001b[B', ESC = '\u001b';
const local: ModelReference = { providerId: 'local-openai', providerVersion: 1, modelId: 'chat', modelVersion: 1 };
const mounted: ReturnType<typeof mountWorkline>[] = [], servers: Server[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) view.instance.unmount();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
const grants = [
  { id: 'models', effect: 'allow', actions: ['register', 'inspect'], scopes: 'all', principals: me, resource: { kind: 'model-catalog', ids: 'all' } },
  { id: 'activation', effect: 'allow', actions: ['activate', 'deactivate', 'inspect'], scopes: 'all', principals: me, resource: { kind: 'model-activation', ids: 'all' } },
  { id: 'invoke-all', effect: 'allow', actions: ['invoke', 'inspect', 'inspect-content'], scopes: 'all', principals: me, resource: { kind: 'model-invocation', ids: 'all' } },
  { id: 'config', effect: 'allow', actions: ['read', 'write'], scopes: 'all', principals: me, resource: { kind: 'config', ids: 'all' } },
];
const sse = (type: string, payload: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;

describe.skipIf(process.platform !== 'linux')('W6: real terminal model switching with free provider fixtures', () => {
  it('one confirmation sends the next turn to Claude; cache migration alone remains valid; stale catalog activation is repaired before repinning', async context => {
    const probe = createProbe();
    const error = await new Promise<NodeJS.ErrnoException | null>(resolve => { probe.once('error', resolve); probe.listen(0, '127.0.0.1', () => probe.close(() => resolve(null))); });
    if (error?.code === 'EPERM' || error?.code === 'EACCES') context.skip(`Loopback fixture unavailable: ${error.code}`);
    if (error) throw error;
    const f = await runtime({ extraGrants: grants, windowTokens: 1_050_000, serviceLanguage: 'tr' });
    const path = join(f.project, '.deckent/config.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    config.service.responseMaxBytes = 1_048_576;
    config.terminal = { ...config.terminal, scopeId: 'scope' }; // governed config writes (cache panel) resolve the terminal scope
    await writeFile(path, JSON.stringify(config)); clearConfigCache();
    const { key, caPem } = await createLocalTls(f.project), requests: Record<string, unknown>[] = [];
    const server = createServer({ key, cert: caPem }, (req, res) => {
      const chunks: Buffer[] = []; req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (req.url?.endsWith('/count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ input_tokens: 30 })); return; }
        requests.push(body); res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse('message_start', { message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model,
          content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } })
          + sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
          + sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Claude fixture yanıtı.' } })
          + sse('content_block_stop', { index: 0 }) + sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } })
          + sse('message_stop', {}));
      });
    });
    servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('FIXTURE_ADDRESS');
    const endpoint = `https://127.0.0.1:${address.port}`;
    const registry = parseProviderConnectRegistry({ ...PROVIDER_CONNECT_REGISTRY, kinds: [{ id: 'claude-fixture', labelKey: 'tui.provider.kind.anthropicApi', available: true,
      endpoint: { default: endpoint, editable: false }, key: { required: true, secretName: 'DECKENT_ANTHROPIC_KEY' }, probe: null,
      connect: { adapter: 'anthropic-messages-http', chatPath: '/v1/messages', seed: 'anthropic-api' } }] });
    const options = { env: { ...f.env, DECKENT_ANTHROPIC_KEY: 'fixture-only-not-a-provider-key' }, heal: false as const };
    Object.assign(f.env, { DECKENT_ANTHROPIC_KEY: options.env.DECKENT_ANTHROPIC_KEY });
    await grantFixtureSecrets(f.project, 'scope', ['DECKENT_ANTHROPIC_KEY'], options); // PRE-8 v2: the admin lent the main-vault key to this project.
    await f.start();
    const connected = await asPerson(() => connectConfiguredModel(f.project, { schemaVersion: 1, commandId: 'connect-claude', scopeId: 'scope', connection: 'claude-fixture', endpoint: null,
      model: { nativeId: 'claude-sonnet-5-5' } }, options, { registry }));
    expect(connected.status).toBe('connected');
    const reference = connected.reference;
    // Fixture TLS is authored before any provider transport. All subsequent mutations go through the real governed config writer.
    const setup = JSON.parse(await readFile(path, 'utf8'));
    const claudeProfile = setup.provider_invocation_profiles.profiles.find((p: { reference: ModelReference }) => p.reference.providerId === reference.providerId);
    // SPEND-HOLDS x MODEL-SWITCH: a model output cap (64) below the terminal cap (128) stays switchable; readiness previews the effective cap a turn reserves.
    claudeProfile.adapter.definition.tls = { caPem }; claudeProfile.adapter.definition.maxOutputTokens = 64;
    await writeFile(path, JSON.stringify(setup)); clearConfigCache();
    const ready = await inspectConfiguredModelReadiness(f.project, 'scope', reference, options) as { command: { nativeRequest: { max_completion_tokens: number } } };
    expect(ready.command.nativeRequest.max_completion_tokens).toBe(64);
    const host = { inspectDeclaredModels, inspectModelBinding, inspectModelActivation: inspectConfiguredModelActivation, describeTerminalChatPlan: describeTerminalChat,
      inspectInvocableModels: inspectConfiguredInvocableModels, inspectModelReadiness: inspectConfiguredModelReadiness, prepareModelSwitch: (...args: Parameters<typeof prepareConfiguredModelSwitch>) => asPerson(() => prepareConfiguredModelSwitch(...args)),
      listSecretNames: async () => ({ schemaVersion: 1 as const, backend: 'fixture', names: ['DECKENT_ANTHROPIC_KEY'] }) };
    const source = modelPanelSource(f.project, 'scope', host, options, 'tr');
    // The composed stream binds its real command to the workline context (as session-approval-terminal); the fixture names that scope.
    const view = mountWorkline({ model: 'chat', context: { installationId: 'fixture-installation', projectId: 'fixture-project', scopeId: 'scope' }, panels: { ports: { model: source }, labels: terminalPanelLabels('tr') },
      streamTurn: (messages, signal, input) => streamTerminalAgentTurn({ projectRoot: f.project, scopeId: 'scope', messages, options, signal,
        ...input }, { chatTurn: async (_root, command, onEvent) => f.client().chatTurn(command, onEvent), cancelChatTurn: async (_root, command) => f.client().cancelChatTurn(command) }) });
    mounted.push(view); await settle(60);
    // A step's frame is written at commit, its key listener attaches in a passive effect: yield one check phase so a key never precedes it.
    const press = async (...keys: string[]) => { for (const key of keys) { await new Promise(resolve => setImmediate(resolve)); view.stdin.write(key); await settle(35); } };
    // The /model provider groups follow the canonical catalog order (provider id): anthropic-api, then local-openai.
    const CLAUDE = 'anthropic-api', LOCAL = 'local-openai';
    // Each picker step renders asynchronously (group list, model list, readiness, confirmation), so every key waits for the step it acts on.
    const frame = () => view.stdout.frame, loading = t('tui.panel.loading', {}, 'tr');
    const openGroup = async (provider: typeof CLAUDE | typeof LOCAL) => {
      // The status line and transcript also name providers, so wait for the loaded group rows themselves.
      await press('/model', ENTER); await until(() => frame().includes(`${CLAUDE} ›`) && frame().includes(`${LOCAL} ›`) && !frame().includes(loading), 'provider groups');
      if (provider === LOCAL) { await press(DOWN); await until(() => new RegExp(`> +${LOCAL} ›`).test(frame()), 'provider cursor'); }
      // Names arrive before readiness. Enter on a Checking row is deliberately ignored, so wait for its check before selecting it.
      await press(ENTER); await until(() => frame().includes(`› ${provider}`) && !frame().includes(loading)
        && !frame().includes(t('tui.model.checking', {}, 'tr')), 'checked provider models');
    };
    const switchTo = async (provider: typeof CLAUDE | typeof LOCAL) => {
      const sent = requests.length;
      await openGroup(provider); await press(ENTER);
      expect(requests.length).toBe(sent); // preparing a switch sends no model request
      // Choosing the model first prepares the switch (readiness); the confirmation step appears only after it.
      await until(() => frame().includes(t('tui.panel.model.session', {}, 'tr')), 'confirmation step');
      await press(ENTER); // the only confirmation after choosing the model
      // After the confirmation the window shows its loading state until the switch is prepared; typing before it closes goes to the window.
      await until(() => !frame().includes(t('tui.model.title', { scope: 'scope' }, 'tr')) && !frame().includes(loading) && frame().includes('READY'), 'switch closes');
    };
    const localTurn = async () => { f.state.script.push({ content: 'Local fixture yanıtı.' }); await press('local turn', ENTER); await until(() => view.stdout.text.includes('Local fixture yanıtı.'), 'local answer');
      await until(() => view.stdout.frame.includes('READY') && !view.stdout.frame.includes('QUEUED'), 'local turn settled'); }; // a /model typed mid-turn is queued
    await localTurn();
    await switchTo(CLAUDE); await press('Claude turn', ENTER);
    await until(() => requests.length === 1 && view.stdout.text.includes('Claude fixture yanıtı.'), 'new model next turn');
    expect(requests[0]!.model).toBe('claude-sonnet-5-5'); expect(f.state.requests).toHaveLength(1);
    const activationBefore = (await inspectConfiguredModelActivation(f.project, { schemaVersion: 1, scopeId: 'scope', reference }, options)).activation;
    const app = createConfiguredConfigApplication(f.project, options), principal = await resolveConfiguredConfigPrincipal(f.project, 'scope', options);
    // The cache window binds the config application factory (ConfigCommandContext.configApplication), as the terminal does (terminal.ts).
    const cache = cachePanelPort(f.project, 'scope', { planProfileCache: planConfiguredProfileCache, configApplication: createConfiguredConfigApplication,
      resolveConfigPrincipal: resolveConfiguredConfigPrincipal }, options, 'tr');
    expect((await cache.apply((await cache.inspect())!)).status).toBe('applied');
    expect((await inspectConfiguredModelActivation(f.project, { schemaVersion: 1, scopeId: 'scope', reference }, options)).activation).toEqual(activationBefore);
    const cached = await f.client().chatTurn({ schemaVersion: 1, turnId: 'cache-only', scopeId: 'scope', reference, messages: [{ role: 'user', content: 'cache-only' }] }, () => undefined);
    expect(cached.finish).toBe('stop'); expect(requests[1]!.cache_control).toEqual({ type: 'ephemeral' });
    await switchTo(LOCAL);
    const current = JSON.parse(await readFile(path, 'utf8'));
    const changed = await app.submit('set', { keyPath: 'provider_catalog', value: { ...current.provider_catalog, revision: 'catalog-after-cache' }, layer: 'project', scopeId: 'scope', principal,
      commandId: 'catalog-after-cache' });
    expect(changed.status).toBe('applied');
    // CONVO-PARSERS: a direct turn on the stale activation is repaired inside invoke before any send — the governed activation admission (activate
    // grant, delivery fit) re-pins the SAME binding at the new catalog revision; nothing is sent under the stale one. P1 DELIVERY-FIT: the
    // connect-seeded profile keeps headroom, so the cache migration plus the fixture CA still deliver and the repair is admitted.
    const stale = await f.client().chatTurn({ schemaVersion: 1, turnId: 'stale-proof', scopeId: 'scope', reference, messages: [{ role: 'user', content: 'stale' }] }, () => undefined);
    expect(stale.finish).toBe('stop'); expect(requests).toHaveLength(3); expect(requests[2]!.model).toBe('claude-sonnet-5-5');
    const repaired = (await inspectConfiguredModelActivation(f.project, { schemaVersion: 1, scopeId: 'scope', reference }, options)).activation!;
    expect(repaired.revision).toBe(activationBefore!.revision + 1);
    expect(repaired.catalogRevision).toBe('catalog-after-cache'); expect(repaired.binding).toEqual(activationBefore!.binding);
    // The /model switch back finds the repaired activation current: it pins without another activation.
    await switchTo(CLAUDE); await press('after migration', ENTER);
    await until(() => requests.length === 4, 'current activation next turn');
    expect((await inspectConfiguredModelActivation(f.project, { schemaVersion: 1, scopeId: 'scope', reference }, options)).activation).toEqual(repaired);
    expect(requests[3]!.model).toBe('claude-sonnet-5-5'); expect(requests[3]!.cache_control).toEqual({ type: 'ephemeral' });
    // A known unsupported adapter is refused before pin; the previous Claude pin keeps serving the next turn.
    const unsupported = JSON.parse(await readFile(path, 'utf8')).provider_invocation_profiles;
    unsupported.profiles.find((p: { reference: ModelReference }) => p.reference.providerId === local.providerId).adapter = { id: 'fixture-unsupported', version: 1, definition: {} };
    expect((await app.submit('set', { keyPath: 'provider_invocation_profiles', value: unsupported, layer: 'project', scopeId: 'scope', principal,
      commandId: 'unsupported-adapter' })).status).toBe('applied');
    expect((await source.inspect()).choices.find(choice => choice.reference.providerId === local.providerId)?.blocked).toBe(t('model.invocable.unsupported', {}, 'tr'));
    await openGroup(LOCAL); await until(() => frame().includes('Bu bağlantı bu sohbette kullanılamıyor') && frame().includes('/provider'), 'refusal and next step'); await press(ENTER, ESC, ESC);
    await press('still Claude', ENTER); await until(() => requests.length === 5, 'refused switch preserves pin');
    expect(f.state.requests).toHaveLength(1);
  }, 60_000);

  // PRE-10 OTURUM-MODEL-PIN (owner 2026-10-21): the same real /model window and composed stream on a fresh installation with no persistent model.
  it('with no configured model, choosing "this session only" in /model sends the first turn to the pinned model (PRE-10)', async () => {
    const f = await runtime({ extraGrants: grants, windowTokens: 1_050_000, serviceLanguage: 'tr' });
    const path = join(f.project, '.deckent/config.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    config.service.responseMaxBytes = 1_048_576;
    delete config.terminal.chat.reference; config.terminal.scopeId = 'scope';
    await writeFile(path, JSON.stringify(config)); clearConfigCache();
    const options = { env: f.env, heal: false as const };
    await f.start();
    const host = { inspectDeclaredModels, inspectModelBinding, inspectModelActivation: inspectConfiguredModelActivation, describeTerminalChatPlan: describeTerminalChat,
      inspectInvocableModels: inspectConfiguredInvocableModels, inspectModelReadiness: inspectConfiguredModelReadiness, prepareModelSwitch: (...args: Parameters<typeof prepareConfiguredModelSwitch>) => asPerson(() => prepareConfiguredModelSwitch(...args)),
      listSecretNames: async () => ({ schemaVersion: 1 as const, backend: 'fixture', names: [] as string[] }) };
    const source = modelPanelSource(f.project, 'scope', host, options, 'tr');
    const view = mountWorkline({ model: 'chat', context: { installationId: 'fixture-installation', projectId: 'fixture-project', scopeId: 'scope' }, panels: { ports: { model: source }, labels: terminalPanelLabels('tr') },
      streamTurn: (messages, signal, input) => streamTerminalAgentTurn({ projectRoot: f.project, scopeId: 'scope', messages, options, signal,
        ...input }, { chatTurn: async (_root, command, onEvent) => f.client().chatTurn(command, onEvent), cancelChatTurn: async (_root, command) => f.client().cancelChatTurn(command),
        preflight: assertTerminalChatReady }) });
    mounted.push(view); await settle(60);
    const press = async (...keys: string[]) => { for (const key of keys) { await new Promise(resolve => setImmediate(resolve)); view.stdin.write(key); await settle(35); } };
    const frame = () => view.stdout.frame, loading = t('tui.panel.loading', {}, 'tr');
    await press('/model', ENTER); await until(() => frame().includes('chat (local-openai)') && !frame().includes('[engellendi]') && !frame().includes(loading)
      && !frame().includes(t('tui.model.checking', {}, 'tr')), 'checked model list');
    await press(ENTER); await until(() => frame().includes(t('tui.panel.model.session', {}, 'tr')), 'confirmation step');
    await press(ENTER); await until(() => !frame().includes(t('tui.model.title', { scope: 'scope' }, 'tr')) && !frame().includes(loading) && frame().includes('READY'), 'switch closes');
    // The pin is for this session only: no setting was written; the only model declared here is in effect by itself (BeUser AYSE-13), never a saved choice.
    expect(await describeTerminalChat(f.project, options)).toMatchObject({ status: 'ready', source: 'connected' });
    f.state.script.push({ content: 'Yalnız oturum yanıtı.' }); await press('first turn', ENTER);
    await until(() => view.stdout.text.includes('Yalnız oturum yanıtı.'), 'pinned first turn answer');
    expect(f.state.requests).toHaveLength(1);
  }, 60_000);
});


async function asPerson<T>(operation: () => Promise<T>): Promise<T> {
  const witness = vi.spyOn(witnessAdapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  const markers = Object.keys(personMarkersUnset()).filter(key => process.env[key] !== undefined);
  const values = markers.map(key => process.env[key]!);
  for (const key of markers) delete process.env[key];
  try { return await operation(); }
  finally {
    witness.mockRestore();
    for (const [index, key] of markers.entries()) process.env[key] = values[index]!;
  }
}
