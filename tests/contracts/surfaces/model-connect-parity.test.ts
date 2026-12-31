import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { ModelConnectCommand, ModelConnectResult } from '#domain/index.js';
import { createMcpServer, type McpApplications } from '#surfaces/core/mcp/index.js';
import { modelsCommand, renderModelConnect, connectBindingNotes, connectWorkerFacts, connectWorkerNote } from '#surfaces/core/cli-models/index.js';
import { modelConnectLines } from '#surfaces/core/work-labels/index.js';
import { createNativeCodingTemplate } from '#adapters/index.js';
import { t } from '#platform/index.js';
import { connectConfiguredModel } from '#composition/core/model-connect/index.js';
import { PROVIDER_CONNECT_KINDS, providerConnectFamily, providerConnectHelpKinds } from '#adapters/core/provider-connect/index.js';
import { main as cliMain } from '#surfaces/core/cli/index.js';
import * as sdk from '../../../src/index.js';

// T4-B models.connect: one typed contract on every surface — the CLI, MCP and the SDK hand the same command to the same application and return
// the same result shape (the terminal's /provider model step calls the CLI context's handler, see terminal-provider-model-ports).
const result: ModelConnectResult = { schemaVersion: 1, operation: 'models.connect', commandId: 'c-1', scopeId: 'scope', connection: 'openai-api', status: 'connected',
  reference: { providerId: 'openai-api', providerVersion: 1, modelId: 'gpt-6-luna', modelVersion: 1 }, credentialRef: 'DECKENT_OPENAI_KEY', keyStored: true,
  steps: { catalog: 'written', declaration: 'written', profile: 'written', activation: 'written', carried: 0 }, notCarried: [], carriedModels: [], tariff: 'unmetered', approval: null, service: 'current' };
/** K4: a model of this channel still on at an older catalog revision after the connect, with the values `deckent models activate` takes. */
const stale = { reference: { providerId: 'openai-api', providerVersion: 1, modelId: 'gpt-6-astra', modelVersion: 1 }, activationRevision: 3, bindingDigest: 'b'.repeat(64), catalogRevision: 'connect-new' };
const command: ModelConnectCommand = { schemaVersion: 1, commandId: 'c-1', scopeId: 'scope', connection: 'openai-api', endpoint: null, model: { nativeId: 'gpt-6-luna' } };

describe('models.connect surface parity', () => {
  it('the CLI parses its flags into the one command and prints the application result unchanged as JSON', async () => {
    const seen: unknown[] = [], out: string[] = [];
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'openai-api', '--model', 'gpt-6-luna', '--command-id', 'c-1', '--json'], {
      root: '/project', env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never,
      connectModel: async (_root, input) => { seen.push(input); return result; } });
    expect(seen).toEqual([command]);
    expect(JSON.parse(out.join(''))).toEqual(result);
    const cli = { configDir: '/login', delegate: [] };
    const partial: ModelConnectResult = { ...result, cli, models: [{ nativeId: 'new', state: 'cliTooOld', version: '2.1.353', minimum: '2.1.354', remainingDelegate: ['ai'] }] };
    out.length = 0;
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'claude-cli-subscription', '--delegate', 'none', '--json'], {
      env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never, connectModel: async () => partial });
    expect(JSON.parse(out.join(''))).toEqual(partial);
    for (const locale of ['en', 'tr'] as const) {
      const lines = (value: ModelConnectResult) => {
        const billing = value.cli ? 'subscription' : 'metered';
        return [renderModelConnect(value, locale, undefined, billing), modelConnectLines(value, 'test', locale, billing).map(row => row.text).join(' ')];
      };
      for (const line of lines(partial)) {
        expect(line).toContain('2.1.353'); expect(line).toContain('2.1.354'); expect(line).not.toContain(t('headless.connect.personOnly', {}, locale));
      }
      for (const line of lines({ ...partial, credentialRef: null, models: [{ nativeId: 'enabled', state: 'connected' }, { nativeId: 'disabled', state: 'inactive', remainingDelegate: ['ai'] }] })) {
        expect(line).toContain(locale === 'en' ? 'Skipped disabled' : 'disabled atlandı');
        expect(line).toContain('ai'); expect(line).not.toMatch(/CLI version|CLI sürümü|tariff|tarife/u);
      }
      const opus = { ...result.reference, providerId: 'anthropic-api', modelId: 'claude-opus-5-6' }, sonnet = { ...opus, modelId: 'claude-sonnet-5-6' };
      const api = { ...result, connection: 'anthropic-api', reference: sonnet };
      for (const value of [{ ...api, reference: opus }, { ...api, models: [{ state: 'connected' as const, nativeId: opus.modelId, reference: opus }] }])
        for (const line of lines(value)) expect(line).toContain(locale === 'en' ? '30 days' : '30 gün');
      for (const value of [api, { ...api, reference: { ...opus, providerId: 'another' } }]) for (const line of lines(value)) expect(line).not.toContain('30 ');
    }
    // An exact declared reference instead of a seed id.
    seen.length = 0;
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'local-openai', '--endpoint', 'http://127.0.0.1:8000', '--reference', 'local@1/qwen@2',
      '--command-id', 'c-2', '--json'], { root: '/project', env: {}, stdout: { write: () => true } as never, connectModel: async (_root, input) => { seen.push(input); return result; } });
    expect(seen).toEqual([{ schemaVersion: 1, commandId: 'c-2', scopeId: 'scope', connection: 'local-openai', endpoint: 'http://127.0.0.1:8000',
      model: { reference: { providerId: 'local', providerVersion: 1, modelId: 'qwen', modelVersion: 2 } } }]);
    // Both model forms together remain invalid; omission requests a pull.
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'anthropic-api', '--command-id', 'pull'], {
      env: {}, connectModel: async (_root, input) => { expect(input.model).toEqual({ pull: 'available' }); return result; }, stdout: { write: () => true } as never });
    await expect(modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'anthropic-api', '--command-id', 'bad', '--model', 'x', '--reference', 'p@1/m@1'], {
      env: {}, connectModel: async () => result })).rejects.toMatchObject({ code: 'CLI_USAGE' });
  });

  it('BeUser M-26: --scope defaults to an explicit flag or this folder\'s scope and --command-id is generated; a refusal names the argument', async () => {
    const seen: ModelConnectCommand[] = [], context = { root: '/project', env: {}, stdout: { write: () => true } as never, connectModel: async (_root: string, input: ModelConnectCommand) => { seen.push(input); return result; } };
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'codex-cli-subscription', '--model', 'gpt-6.1-sol', '--json'], context);
    expect(seen[0]).toMatchObject({ scopeId: 'scope', connection: 'codex-cli-subscription', model: { nativeId: 'gpt-6.1-sol' } }); expect(seen[0]!.commandId).toMatch(/^connect-[0-9a-f-]{36}$/u);
    for (const [argv, flag] of [[['--model', 'x'], '--connection'], [['--connection', 'openai-api', '--bogus', 'x'], '--bogus']] as const) {
      const error = await modelsCommand(['models', 'connect', '--scope', 'scope', ...argv], context).catch((caught: { code?: string; message?: string }) => caught);
      expect(error).toMatchObject({ code: 'CLI_USAGE' }); expect(String((error as Error).message)).toContain(flag);
    }
  });

  it('Astra R3 + F4: a generated command id that waits for approval prints the exact resume command (argv tokens in every language); running it reuses the same id', async () => {
    const seen: ModelConnectCommand[] = [], out: string[] = [];
    const pending = { ...result, status: 'approval-pending', approval: { approvalId: 'ap-1', keyPath: 'provider_invocation_profiles', layer: 'project' } } as unknown as ModelConnectResult;
    const context = { root: '/project', env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never, connectModel: async (_root: string, input: ModelConnectCommand) => { seen.push(input); return pending; } };
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'openai-api', '--model', 'gpt-6-luna'], context);
    const printed = /(deckent models connect .*--command-id \S+)/u.exec(out.join(''))?.[1];
    expect(printed).toContain(`--command-id ${seen[0]!.commandId}`); expect(out.join('')).toContain('ap-1');
    // A provider id may start with `-`: only the inline form is read back.
    out.length = 0; const dashed: ModelConnectCommand[] = [], dashedContext = { ...context, connectModel: async (_root: string, input: ModelConnectCommand) => { dashed.push(input); return pending; } };
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'openai-api', '--reference=-p@1/m@1'], dashedContext);
    await modelsCommand(/(deckent models connect .*--command-id \S+)/u.exec(out.join(''))![1]!.split(' ').slice(1), dashedContext);
    expect(dashed[1]).toEqual(dashed[0]); out.length = 0;
    const textExit = await cliMain(printed!.split(' ').slice(1), context);
    expect(seen).toHaveLength(2); expect(seen[1]).toEqual(seen[0]);
    out.length = 0;
    const jsonExit = await cliMain([...printed!.split(' ').slice(1), '--json'], context);
    expect(JSON.parse(out.join(''))).toEqual(pending);
    expect([textExit, jsonExit]).toEqual([1, 1]);
    // F4: a Turkish environment still prints a runnable resume command (argv tokens, never the in-sentence "… komutu" phrase).
    vi.stubEnv('DECKENT_LANGUAGE', 'tr');
    try {
      const seen: ModelConnectCommand[] = [], out: string[] = [];
      const pending = { ...result, status: 'approval-pending', approval: { approvalId: 'ap-1', keyPath: 'provider_invocation_profiles', layer: 'project' } } as unknown as ModelConnectResult;
      const context = { root: '/project', env: { DECKENT_LANGUAGE: 'tr' }, stdout: { write: (text: string) => { out.push(text); return true; } } as never,
        connectModel: async (_root: string, input: ModelConnectCommand) => { seen.push(input); return pending; } };
      await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'openai-api', '--model', 'gpt-6-luna'], context);
      const printed = /(deckent models connect .*--command-id \S+)/u.exec(out.join(''))?.[1];
      expect(printed).toMatch(/^deckent models connect --scope /u);
      await modelsCommand(printed!.split(' ').slice(1), context);
      expect(seen[1]).toEqual(seen[0]);
    } finally { vi.unstubAllEnvs(); }
  });

  it('L181: ids that start with "-" survive the printed connect and activate commands; a separate dash value is still a flag', async () => {
    const seen: ModelConnectCommand[] = [], activated: unknown[] = [], out: string[] = [], dash = { ...stale, reference: { ...stale.reference, modelId: '-astra' } };
    const pending = { ...result, scopeId: '-ops', status: 'approval-pending', approval: { approvalId: 'ap-1', keyPath: 'provider_catalog', layer: 'project' }, staleActivations: [dash] } as unknown as ModelConnectResult;
    const context = { root: '/project', env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never,
      connectModel: async (_root: string, input: ModelConnectCommand) => { seen.push(input); return pending; },
      admitModelActivation: async (_root: string, input: unknown) => { activated.push(input); throw new Error('stop after parse'); } };
    await modelsCommand(['models', 'connect', '--scope=-ops', '--connection', 'openai-api', '--model', 'gpt-6-luna'], context);
    expect(seen[0]).toMatchObject({ scopeId: '-ops' });
    await cliMain(/(deckent models connect .*--command-id \S+)/u.exec(out.join(''))![1]!.split(' ').slice(1), context);
    expect(seen[1]).toEqual(seen[0]);
    const activate = /(deckent models activate .*)/u.exec(out.join(''))![1]!.replace('<new id>', 'a-1');
    await modelsCommand([...activate.split(' ').slice(1), '--json'], context as never).catch(() => undefined);
    expect(activated).toMatchObject([{ scopeId: '-ops', reference: { modelId: '-astra' } }]);
    await expect(modelsCommand(['models', 'connect', '--scope', '-ops', '--connection', 'openai-api'], context)).rejects.toMatchObject({ code: 'CLI_USAGE' });
  });

  it('BeUser alpha.56.1 (Ayşe): the person\'s text leads with the model and its state; the reference, key and bookkeeping steps follow', async () => {
    const out: string[] = [];
    await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'local-openai', '--command-id', 'c-3', '--lang', 'tr'], { root: '/project', env: {},
      stdout: { write: (text: string) => { out.push(text); return true; } } as never, connectModel: async () => ({ ...result, models: [{ nativeId: 'Qwen3.8', state: 'connected' }], staleActivations: [stale] }) as never });
    const lines = out.join('').trim().split('\n');
    expect(lines[0]).toBe('Qwen3.8: bağlandı ve açık'); expect(lines[1]).toContain('scope kapsamına bağlandı');
    expect(lines.findIndex(line => line.startsWith('Katalog:'))).toBeGreaterThan(1);
    // K4: the model left at an older catalog revision is named with the exact step (the connect itself succeeded).
    const named = lines.findIndex(line => line.startsWith('openai-api@1/gpt-6-astra@1:'));
    expect(lines.slice(named, named + 2)).toEqual(['openai-api@1/gpt-6-astra@1: Etkinlik eski katalog revizyonuna ait. Bu kapsamda yeniden etkinleştirin.',
      `deckent models activate --scope=scope --provider=openai-api --provider-version 1 --model=gpt-6-astra --model-version 1 --command-id <yeni kimlik> --expected-revision 3 --binding-digest ${'b'.repeat(64)} --catalog-revision=connect-new`]);
  });

  it('S3-3: the CLI kind takes the executable, the login dir and the consent choice into the same command; the result names the login and the consent', async () => {
    const seen: unknown[] = [], out: string[] = [], cli = { ...result, connection: 'claude-cli-subscription', credentialRef: null, keyStored: null, cli: { configDir: '/home/p/.claude', delegate: ['ai'] }, worker: 'image-required' as const };
    const run = (extra: string[]) => modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'claude-cli-subscription', '--model', 'vendor-model', '--command-id', 'c-9', ...extra],
      { root: '/project', env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never, connectModel: async (_root, input) => { seen.push(input); return cli; } });
    await run(['--executable', '/opt/cli', '--config-dir', '/home/p/.claude', '--delegate', 'ai', '--lang', 'en']);
    await run(['--delegate', 'none', '--json']);
    await run([]);
    const base = { schemaVersion: 1, commandId: 'c-9', scopeId: 'scope', connection: 'claude-cli-subscription', endpoint: null, model: { nativeId: 'vendor-model' } };
    expect(seen).toEqual([{ ...base, cli: { executable: '/opt/cli', configDir: '/home/p/.claude' }, delegate: ['ai'] }, { ...base, delegate: [] }, base]);
    expect(out[0]).toContain('CLI login used: /home/p/.claude'); expect(out[0]).toContain('Besides you, these may use this login after your consent: AI actors (ai): agents that work for you, coding workers included (workers need this).'); // R1b: the consent card's words
    // No readable configuration here: one-shot only and no claim about work kinds (neither the /setup steps nor a worker image).
    expect(out[0]).toContain('whether a work kind uses this subscription is not known'); expect(out[0]).not.toContain('worker image'); expect(out[0]).not.toContain('open /setup');
    // No work kind and no CLI pin: the step that makes it a worker.
    expect(connectWorkerNote(cli, { bound: false, pinned: false }, 'en')).toContain('open /setup and choose this subscription for coding work'); expect(connectWorkerNote(cli, { bound: false, pinned: false }, 'en')).not.toMatch(/BeUser|<[a-z-]+>/u); // walk A4
    expect(modelConnectLines(cli, 'x', 'tr', 'subscription', [connectWorkerNote(cli, { bound: false, pinned: false }, 'tr')!]).map(row => row.text)).toContain(t('headless.connect.workerKindRequired', {}, 'tr'));
    // A kind bound to this login, or any kind's CLI pin (a Docker template), keeps the pinned-CLI wording; both are read from the registry.
    const template = createNativeCodingTemplate(undefined, { provider: 'claude', cliVersion: '2.1.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' },
      { schemaVersion: 1, connectionId: 'aabbccdd-1234-4123-8123-123456789abc', protocolFamily: 'claude-code-stream-json', profileDigest: 'b'.repeat(64), resourceKey: 'opaque',
        definition: { schemaVersion: 1, executable: '/opt/cli', configDir: '/home/p/.claude', stateDir: '/fixture/state', ownerUid: 1000, minCliVersion: '2.1.0', delegatedUse: null } });
    const config = { admission: { registry: { schemaVersion: 1, revision: 'r', profiles: [template], kinds: [{ kind: 'code', profile: { id: template.id, version: template.version } }],
      evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] } } };
    expect([await connectWorkerFacts(config, cli), await connectWorkerFacts(config, { ...cli, cli: { ...cli.cli, configDir: '/other/login' } })]).toMatchObject([{ bound: true, pinned: true }, { bound: false, pinned: true }]);
    const docker = createNativeCodingTemplate({ imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000,
      controlTimeoutMs: 10000, outputBytes: 65536 }, { provider: 'codex', cliVersion: 'codex-cli 9.1.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' });
    const imaged = { admission: { registry: { ...config.admission.registry, profiles: [docker], kinds: [{ kind: 'code', profile: { id: docker.id, version: docker.version } }] } } };
    expect(await connectWorkerFacts(imaged, cli)).toMatchObject({ bound: false, pinned: true });
    for (const facts of [{ bound: true, pinned: true }, { bound: false, pinned: true }]) expect(renderModelConnect(cli, 'en', undefined, 'subscription', facts)).toContain(t('models.connect.workerImageRequired', {}, 'en'));
    // A consent without AI actors: the one-shot note names the consent step too, and a bound kind is warned even when its worker was activated.
    // Every field of the step comes from ONE verified profile (model, executable, login dir, its own classes), never the shared `cli` field.
    const systemOnly = { ...cli, cli: { ...cli.cli, delegate: ['system' as const] } };
    const source = { model: 'vendor-model', executable: '/opt/my cli', configDir: '/home/p/.claude', owned: false, classes: ['system'] };
    const step = "deckent models connect --scope scope --connection claude-cli-subscription --model vendor-model --executable '/opt/my cli' --config-dir /home/p/.claude --delegate 'ai,system'";
    expect(connectWorkerNote(systemOnly, { bound: false, pinned: false, consent: source }, 'en')).toContain(step);
    // Walk A6 5 (E-3): inside onboarding the next card chooses the work kind: no "open /setup" sentence; the consent step stays; the CLI keeps both.
    expect(connectWorkerNote(systemOnly, { bound: false, pinned: false, consent: source }, 'en', true)).toBe(t('headless.connect.workerConsent', { command: step }, 'en'));
    expect(connectWorkerNote(cli, { bound: false, pinned: false }, 'en', true) ?? '').not.toContain('open /setup');
    expect(connectWorkerNote({ ...systemOnly, worker: 'written' }, { bound: true, pinned: true, consent: source }, 'en')).toBe(`${t('headless.connect.workerRefused', {}, 'en')} ${t('headless.connect.workerConsent', { command: step }, 'en')}`);
    // The Brain's own login dir needs no --config-dir; a bulk connect whose shared field says `ai` still follows the source profile's own classes.
    expect(connectWorkerNote(cli, { bound: false, pinned: false, consent: { ...source, owned: true } }, 'en')).toContain("--executable '/opt/my cli' --delegate 'ai,system'");
    // Unverified (unreadable configuration or catalog, no profile): no exact command, only what is missing; an unreadable configuration names no bound kind.
    expect(connectWorkerNote(systemOnly, { bound: false, pinned: false, consent: { missing: 'catalog' } }, 'en'))
      .toContain(t('headless.connect.workerConsentUnverified', { missing: t('headless.connect.consentMissing.catalog', {}, 'en') }, 'en'));
    expect(connectWorkerNote(systemOnly, null, 'en')).not.toContain('deckent models connect --scope');
    // L100: this connect gave `ai`, but the saved profile could not be verified: the consent is unconfirmed, never silently taken as given.
    for (const locale of ['en', 'tr'] as const) for (const missing of ['profile', 'catalog'] as const) {
      const unconfirmed = t('headless.connect.workerConsentUnconfirmed', { missing: missing === 'catalog' ? t('headless.connect.consentMissing.catalog', {}, locale) : t('headless.connect.consentMissing.profile', {}, locale) }, locale);
      expect(connectWorkerNote(cli, { bound: false, pinned: false, consent: { missing } }, locale)).toContain(unconfirmed);
      expect(connectWorkerNote({ ...cli, worker: 'written' }, { bound: true, pinned: true, consent: { missing } }, locale)).toBe(unconfirmed);
    }
    expect(connectWorkerNote({ ...systemOnly, worker: 'written' }, null, 'en')).toBeNull();
    // A stale binding with several provable targets offers the choice; with none, no command is guessed.
    const notes = connectBindingNotes({ bound: true, pinned: true, stale: [{ kind: 'coding', targets: ['p-a', 'p-b'] }, { kind: 'review', targets: [] },
      { kind: 'audit', targets: ['p-c'], scope: 'other', elsewhere: true }] }, 'en');
    // Each choice is its own line; a binding of another scope gets no command, only where and how to repair it.
    expect(notes.slice(1, 3)).toEqual(['deckent coding template --connection p-a --kind coding --apply', 'deckent coding template --connection p-b --kind coding --apply']);
    expect(notes.slice(3)).toEqual([t('headless.connect.bindingNotMovedUnknown', { kind: 'review' }, 'en'), t('headless.connect.bindingNotMovedOtherScope', { kind: 'audit', scope: 'other' }, 'en')]);
    expect([connectWorkerNote({ ...systemOnly, worker: 'written' }, { bound: false, pinned: true, consent: source }, 'en'), connectWorkerNote({ ...cli, worker: 'written' }, { bound: true, pinned: true, consent: { ...source, classes: ['ai'] } }, 'en')]).toEqual([null, null]);
    // Acceptance walk A3 (E11): a `--model` connect gave this model `ai`, but a kind on this login may pick another model that still lacks it.
    // A connect without --model rewrites every model's consent on the connection, so one command covers them (no per-model line, no guessed model).
    const lacking = { kinds: ['code'], models: ['m-2', 'm-3'], scope: 'scope', connection: 'claude-cli-subscription' };
    const wide = connectBindingNotes({ bound: true, pinned: true, consent: { ...source, owned: true, classes: ['ai', 'system'] }, lacking }, 'en');
    expect(wide).toEqual([t('headless.connect.kindsLackConsent', { kinds: 'code', models: 'm-2, m-3',
      command: "deckent models connect --scope scope --connection claude-cli-subscription --executable '/opt/my cli' --delegate 'ai,system'" }, 'en')]);
    expect(connectBindingNotes({ bound: true, pinned: true, consent: source, lacking }, 'en')).toEqual([]); // still without ai: the worker note says it
    for (const bad of [['--delegate', 'everyone'], ['--executable', 'relative/cli']]) await expect(run(bad)).rejects.toMatchObject({ code: expect.stringMatching(/^(CLI_USAGE|MODEL_CONNECT_INVALID)$/u) });
    const help: string[] = [];
    await modelsCommand(['models', 'connect', '--help', '--lang', 'tr'], { root: '/p', env: {}, stdout: { write: (text: string) => { help.push(text); return true; } } as never, connectModel: async () => cli });
    expect(help.join('')).toContain('--delegate none|ai|system|ai,system'); expect(help.join('')).toContain('kodlama işçileri ai ister');
  });

  it('MCP connect_model takes the same command schema and returns the same result', async () => {
    const seen: unknown[] = [];
    const server = createMcpServer({ connectModel: async (input: ModelConnectCommand) => { seen.push(input); return { ...result, staleActivations: [stale] }; } } as McpApplications,
      { maxConcurrentCalls: 1, responseMaxBytes: 1_000_000 }, 'en');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'model-connect-parity', version: '1' });
    await client.connect(clientTransport);
    try {
      const tool = (await client.listTools()).tools.find(item => item.name === 'connect_model');
      expect(tool?.inputSchema.required).toEqual(expect.arrayContaining(['schemaVersion', 'commandId', 'scopeId', 'connection', 'model']));
      const called = await client.callTool({ name: 'connect_model', arguments: command });
      expect(seen).toEqual([command]);
      expect(called.structuredContent ?? JSON.parse((called.content as { text: string }[])[0]!.text)).toEqual({ ...result, staleActivations: [stale] });
    } finally { await client.close(); await server.close(); }
  });

  it('156 connects outside state and names the governed-use limit and recovery in EN/TR', async () => {
    const folder = '/tmp/fixture-outside-sign-in';
    for (const locale of ['en', 'tr'] as const) {
      let out = '';
      await modelsCommand(['models', 'connect', '--scope', 'scope', '--connection', 'claude-cli-subscription', '--model', 'fixture-model',
        '--config-dir', folder, '--lang', locale], { root: '/project', env: { HOME: '/tmp/fixture-home' }, stdout: { write: text => { out += text; return true; } },
        connectModel: async () => ({ ...result, connection: 'claude-cli-subscription', credentialRef: null, keyStored: null,
          cli: { configDir: folder, delegate: [], governedUse: 'outside-installation' } }) });
      expect(out).toContain(locale === 'en' ? 'Connected' : 'bağlandı');
      expect(out).toContain(locale === 'en' ? 'Isolated one-shot model calls can use this connection.' : 'Yalıtılmış tek seferlik model çağrıları bu bağlantıyı kullanabilir.');
      expect(out).toContain(locale === 'en' ? 'Governed chat and workers are not ready because the sign-in folder is outside deckent’s state.'
        : 'Giriş klasörü deckent durum dizininin dışında olduğu için yönetilen sohbet ve işçiler hazır değil.');
      expect(out).toContain('deckent models login --connection claude-cli-subscription');
      expect(out).toContain('--config-dir');
    }
  });

  it('the SDK exports the same application function', () => {
    expect(sdk.connectModel).toBe(connectConfiguredModel);
  });
});

it('connect help lists current connectable kinds from host data in both languages', async () => {
  for (const locale of ['en', 'tr']) {
    const out: string[] = [], kinds = PROVIDER_CONNECT_KINDS.map(kind => ({ id: kind.id, labelKey: kind.labelKey, available: kind.available, connectFamily: providerConnectFamily(kind) }));
    await modelsCommand(['models', 'connect', '--help', '--lang', locale], { env: {}, stdout: { write: (text: string) => { out.push(text); return true; } } as never,
      providerConnect: { kinds } } as never);
    expect(out.join('')).toContain('openrouter'); expect(out.join('')).toContain('claude-cli-subscription');
    expect(out.join('')).toContain('chatgpt-login'); expect(out.join('')).not.toContain('{kinds}');
    out.length = 0;
    expect(await cliMain(['models', 'connect', '--help', '--lang', locale], { env: {},
      stdout: { write: (text: string) => { out.push(text); return true; } } as never,
      helpParams: async key => key === 'cli.help.modelsConnect' ? { kinds: providerConnectHelpKinds() } : {},
      loadHost: async () => { throw new Error('help must not initialize the host'); } })).toBe(0);
    expect(out.join('')).toContain('openrouter'); expect(out.join('')).toContain('claude-cli-subscription'); expect(out.join('')).toContain('chatgpt-login');
    expect(out.join('')).not.toContain('{kinds}'); expect(out.join('')).toContain(locale === 'en' ? 'coding workers need' : 'işçileri ai ister'); // the real help names the worker consent
  }
});
