// S3-3 `models connect claude-cli-subscription` through the real configured paths (governed config writer, ledger catalog, activation, audit) with
// a scripted fake CLI: no real CLI and no model call. Model ids come from the packaged seed, never from this file.
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { DRIVER } from '../support/pty-steps.js';
import * as adapters from '#adapters/index.js';
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createMcpServer, type McpApplications } from '#surfaces/core/mcp/index.js';
import { connectModel } from '../../../src/index.js';
import * as platform from '#platform/index.js';
import * as catalog from '#composition/core/provider-catalog/index.js';
import * as configComposition from '#composition/core/config/index.js';
import { providerPanelPort, subscriptionReadinessPort, subscriptionReadinessText } from '#surfaces/core/terminal-provider/index.js';
import { inspectConfiguredNativeChat } from '#composition/core/terminal-chat/index.js';
import { localNativeAgentReadinessSchema } from '#capabilities/index.js';
import { producedSandboxRefusal, UNPRODUCIBLE_SANDBOX_REFUSAL } from '../../fixtures/native-headless/sandbox-refusal.js';
import { argumentCountRefusal } from '#adapters/core/shell-sandbox-bwrap/index.js';
import { withMcpPrincipal } from '#adapters/index.js';
import { connectConfiguredModel, loginConfiguredHeadless, readConfiguredHeadlessLogins, inspectConfiguredModelReadiness } from '#composition/core/model-connect/index.js';
import * as modelConnect from '#composition/core/model-connect/index.js';
import { configureNativeCodingTemplate, initializeNativeCodingRegistry } from '#composition/core/native-coding/index.js';
import { inspectConfiguredWorkerReadiness } from '#composition/core/runs/index.js';
import { setupMessage } from '#surfaces/core/setup/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { inspectConfiguredModelActivation } from '#composition/core/model-activation/index.js';
import * as activationOwners from '#composition/core/model-activation/index.js';
import * as inspection from '#composition/core/model-inspection/index.js';
import { inspectPolicyTemplate } from '#composition/core/installation/index.js';
import { listIdentityProfiles } from '#composition/core/identity-profile/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { Writable } from 'node:stream';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { resolveConfiguredModelUse } from '#composition/core/model-use/index.js';
import { configuredNativeChatReadiness, inspectSubscriptionReadiness, nativeReadinessQuery } from '#composition/core/subscription-readiness/index.js';
import { parseModelInvocationProfile, CORE_MODEL_ROLES, WORK_CLASS_WORKER_ROLE } from '#domain/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { inspectConfiguredInvocableModels } from '#composition/core/model-invocation/index.js';
import { inspectConfiguredModelCatalog } from '#composition/core/model-activation/index.js';
import seed from '../../../assets/model-catalog/claude-cli-subscription.json' with { type: 'json' };
import workClasses from '../../../assets/native-coding/work-classes.json' with { type: 'json' };
import codexSeed from '../../../assets/model-catalog/codex-cli-subscription.json' with { type: 'json' };
import { textOnlyModelInvocationRequest, roleModelInvocationReference, planSetup, modelInvocationTargetId, ModelActivationStoreError, modelInvocationProfileDigest, ConfigApplication } from '#engine/index.js';
import { connectBindingNotes, connectWorkerFacts } from '#surfaces/core/cli-models/index.js';
import { CODEX_FAMILY, fakeCodexNpm, writeFakeCodexCli } from '../../fixtures/native-headless/codex.js';
import { initLine, assistantLine, resultLine, rateLimitLine, writeFakeCli } from '../../fixtures/native-headless/stream.js';
import { terminalApproval } from '../support/terminal-runtime-client.js';
import { me, runtime } from '../support/chat-turn-harness.js';
import { measureTestShellHost } from '../../fixtures/shell-host.js';
import { settleOnboarding } from '../../fixtures/onboarding-settled.js';
import { personEnv, personMarkersUnset } from '../support/person-env.js';

beforeEach(() => { for (const key of Object.keys(personMarkersUnset())) vi.stubEnv(key, undefined); });
afterEach(() => vi.unstubAllEnvs());

// The MCP actor holds the same grants, so the refusal below is the person-only rule itself, not a missing grant.
const both = [...me, { issuer: `${me[0]!.issuer}/mcp`, subject: me[0]!.subject }];
const grants = [{ id: 'chat', effect: 'allow', actions: ['invoke', 'inspect', 'inspect-content', 'cancel-invocation'], scopes: 'all', principals: both, resource: { kind: 'model-invocation', ids: 'all' } },
  { id: 'config', effect: 'allow', actions: ['write'], scopes: 'all', principals: both, resource: { kind: 'config', ids: 'all' } },
  { id: 'activation', effect: 'allow', actions: ['activate', 'deactivate', 'inspect'], scopes: 'all', principals: both, resource: { kind: 'model-activation', ids: 'all' } }];
const nativeId = seed.recommendedActivations[0]!.modelIds[0]!;
type Profile = { schemaVersion: number; billingAxis?: string; adapter: { id: string; definition: Record<string, unknown> } };
async function harness(preview: boolean | null, auth?: Record<string, unknown>) {
  // S3-5: the CLI runs isolated, so the fake logs into its own state file in the login dir (the one place it may write).
  const f = await runtime({ extraGrants: grants, noServer: true }), configDir = join(f.data, 'claude-login'), bin = join(f.data, 'bin'), logPath = join(configDir, '.claude.json');
  await mkdir(configDir, { mode: 0o700 }); await mkdir(bin);
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  const executable = await writeFakeCli(bin, { logPath, ...(auth ? { auth } : {}) }), options = { env: f.env };
  // alpha.55.1: the retired key is protected, so the fixture sets it as the person at a terminal (the witness attests).
  if (preview !== null) await createConfiguredConfigApplication(f.project, options, undefined, { attest: async () => true }).submit('set', { keyPath: 'models.headless.preview', value: preview, layer: 'global',
    commandId: 'preview-on', scopeId: 'scope', principal: await resolveConfiguredConfigPrincipal(f.project, 'scope', options) });
  const connect = (commandId: string, over: Record<string, unknown> = {}) => connectConfiguredModel(f.project, { schemaVersion: 1, commandId, scopeId: 'scope',
    connection: 'claude-cli-subscription', endpoint: null, model: { nativeId }, cli: { executable, configDir }, ...over }, options);
  const profile = async () => ((JSON.parse(await readFile(join(f.project, '.deckent/config.json'), 'utf8')) as { provider_invocation_profiles: { profiles: Profile[] } })
    .provider_invocation_profiles.profiles.find(item => item.adapter.id === 'native-cli-headless'));
  const spawns = async () => existsSync(logPath) ? (await readFile(logPath, 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { mode: string }).mode) : [];
  return { f, configDir, executable, connect, profile, spawns };
}

async function unwitnessedDelegation(h: Awaited<ReturnType<typeof harness>>) {
  vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false);
  const path = join(h.f.project, '.deckent/config.json'), original = await readFile(path, 'utf8');
  const argv = ['models', 'connect', '--scope', 'scope', '--connection', 'claude-cli-subscription', '--model', nativeId,
    '--executable', h.executable, '--config-dir', h.configDir, '--delegate', 'ai,system', '--command-id', 'f11-cli', '--json'];
  const cli = resolve('dist/composition/core/cli/internal/entry.js');
  // Keep the reproducer's /dev/null input and piped output, without altering the actual models.connect command.
  const denied = await promisify(execFile)('/bin/sh', ['-c', 'exec "$@" </dev/null', 'f11-fixture', process.execPath, cli, ...argv], { cwd: h.f.project,
    env: { ...h.f.env, CLAUDECODE: '1', AI_AGENT: 'fixture-agent' } }).then(value => ({ code: 0, ...value }),
    (error: { code: number; stdout: string; stderr: string }) => error);
  console.info('F11 non-TTY AI CLI:', JSON.stringify(denied));
  expect(denied.code).not.toBe(0); expect(denied.stderr).toContain('AUTHORITY_WITNESS_REQUIRED');
  expect(await readFile(path, 'utf8')).toBe(original); expect(await h.spawns()).toEqual([]);
  await expect(connectModel(h.f.project, { schemaVersion: 1, commandId: 'sdk-delegate', scopeId: 'scope', connection: 'claude-cli-subscription',
    model: { nativeId }, cli: { executable: h.executable, configDir: h.configDir }, delegate: ['ai'] }, { env: h.f.env }))
    .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(await readFile(path, 'utf8')).toBe(original);
  const person = async (extraEnv: Record<string, string>, commandId: string) => {
    // A synthetic person on this test's disposable install, with its own controlling terminal; never the host's login or authority.
    const { stdout } = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli, ...argv.slice(0, -3), '--command-id', commandId, '--json']), '[]', 'tty', 'until-exit'],
      { cwd: h.f.project, env: { ...h.f.env, ...extraEnv }, timeout: 60_000 });
    return JSON.parse(stdout) as { status: number; output: string };
  };
  const agentPty = await person({ CLAUDECODE: '1' }, 'agent-pty');
  expect(agentPty.status).not.toBe(0); expect(agentPty.output).toContain('AUTHORITY_WITNESS_REQUIRED');
  expect(await readFile(path, 'utf8')).toBe(original);
  return { person, cli, argv };
}

afterEach(() => vi.restoreAllMocks());
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});
const sandbox = (await measureTestShellHost()).bubblewrap.status === 'available';
describe.skipIf(process.platform !== 'linux' || !sandbox)('S3-3 models connect claude-cli-subscription (fake CLI, no model call)', () => {
  it.skipIf(process.arch !== 'x64')('G3 connects the Codex npm launcher from PATH and preserves the chosen path', async () => {
    const h = await harness(null), configDir = join(h.f.data, 'codex-g3'), logPath = join(configDir, 'config.toml');
    const { chosen, payload } = await fakeCodexNpm(h.f.data, { logPath }, true);
    await mkdir(configDir, { mode: 0o700 });
    await connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId: 'codex-g3', scopeId: 'scope', connection: 'codex-cli-subscription',
      model: { nativeId: codexSeed.recommendedActivations[0]!.modelIds[0]! }, cli: { configDir } }, { env: { ...h.f.env, PATH: dirname(chosen) } });
    expect((await h.profile())?.adapter.definition.executable).toBe(chosen);
    const probes = (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(probes.map(row => [row.mode, row.program])).toEqual([['version', payload], ['help', payload], ['auth', payload]]);
    expect(probes[0]).toMatchObject({ visibility: [false, false, false, false], writeAccess: 'EROFS' });
  });

  it('describes a new non-program selection in both languages and leaves the connected-path refusal distinct', async () => {
    const h = await harness(null), executable = join(h.f.data, 'plain-text.txt');
    await writeFile(executable, 'A regular file with no execute permission.\n', { mode: 0o600 });
    const error = await h.connect('g3-selection', { cli: { executable, configDir: h.configDir } })
      .catch((failure: unknown) => failure) as platform.DeckentError;
    for (const [locale, selected, connected] of [
      ['en', 'The file you chose is not a program that can be run. It is a regular file without execute permission.',
        'The subscription CLI is missing at the connected path'],
      ['tr', 'Seçtiğiniz dosya çalıştırılabilir bir program değil. Çalıştırma izni olmayan bir normal dosya.',
        "Abonelik CLI'ı bağlanan yolda yok"],
    ] as const) {
      expect.soft(error.localize?.(locale).message).toContain(selected);
      expect.soft(error.localize?.(locale).message).not.toContain(connected);
      expect(platform.ErrorRegistry.get('HEADLESS_CLI_UNAVAILABLE', locale, { check: 'recorded-path-missing' })?.message).toContain(connected);
    }
    expect(await h.spawns()).toEqual([]);
  });

  it('K29: connected profile authors v2 through governed config, lists its connection and returns the same kind to Docker', async () => {
    const h = await harness(null); await h.connect('k29-connect');
    const path = join(h.f.project, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
    const profile = config.provider_invocation_profiles.profiles.find((row: { adapter: { id: string } }) => row.adapter.id === 'native-cli-headless');
    const docker = { imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 268435456, cpus: 1, pids: 64, logMaxSizeKiB: 64, logMaxFiles: 2,
      tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
    // A Claude Docker template as written before alpha.64 (owner 2026-11-08: creating one is refused now).
    const codexTemplate = adapters.createNativeCodingTemplate(docker, { provider: 'codex', cliVersion: '9.1.0 (Claude Code)', discovery: { schemaVersion: 1, mode: 'repository' }, permissionMode: 'unattended' });
    const template = { ...codexTemplate, parameters: { ...codexTemplate.parameters, invocation: { ...(codexTemplate.parameters['invocation'] as object), provider: 'claude' } } };
    config.terminal.scopeId = 'scope';
    const git = { gitExecutable: 'git', timeoutMs: 5000 };
    await writeFile(path, JSON.stringify({ ...config, execution: { git } })); platform.clearConfigCache();
    const unconfigured = await configuredSetup({}).observeSetup(h.f.project, { env: h.f.env });
    const waiting = planSetup(unconfigured.observation, undefined, unconfigured.registry, { phase: 'onboarding' });
    expect(waiting.stages.find(stage => stage.id === 'execution:worker')).toMatchObject({ state: 'skipped', operation: null });
    config.execution = { docker: { ...docker, executable: 'docker' }, git: { gitExecutable: 'git', timeoutMs: 5000 } };
    config.admission = { poolId: 'k29-pool', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: { schemaVersion: 1, revision: 'k29-before', profiles: [template],
      kinds: [{ kind: 'coding', profile: { id: template.id, version: template.version } }], evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] } };
    await writeFile(path, JSON.stringify(config)); platform.clearConfigCache();
    const request = { provider: 'claude', kind: 'coding', connection: profile.id, apply: false }, options = { env: h.f.env }, person = { witness: { attest: async () => true } };
    const before = await readFile(path, 'utf8'), spawns = await h.spawns();
    const preview = await configureNativeCodingTemplate(h.f.project, request, options, person);
    expect(preview.profile.adapter.version).toBe(2); expect(preview.profile.parameters['invocation']).toMatchObject({ discovery: { mode: 'disabled' } }); expect(await readFile(path, 'utf8')).toBe(before); expect(await h.spawns()).toEqual(spawns);
    expect(preview.profile.parameters['worker']).toMatchObject({ definition: profile.adapter.definition, protocolFamily: profile.protocol.family });
    await expect(configureNativeCodingTemplate(h.f.project, { ...request, discovery: 'repository' }, options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_CONNECTION_DISCOVERY_UNSUPPORTED' });
    // Owner R8 (2026-11-05, 2026-11-08): without a Docker toolchain pin the template records the CLI version the connection last proved (the
    // fixture's 9.1.0), not its floor; the floor stays the minimum.
    const pinless = { ...config, admission: { ...config.admission, registry: { ...config.admission.registry, profiles: [{ ...template, parameters: { ...template.parameters,
      invocation: { ...(template.parameters['invocation'] as object), provider: 'codex', cliVersion: 'codex-cli 9.1.0' } } }] } } };
    await writeFile(path, JSON.stringify(pinless)); platform.clearConfigCache();
    const floor = await configureNativeCodingTemplate(h.f.project, request, options, person).catch((error: unknown) => error);
    expect(profile.adapter.definition.minCliVersion).not.toBe('9.1.0'); expect(floor).toMatchObject({ profile: { parameters: { invocation: { cliVersion: '9.1.0' } } } });
    await writeFile(path, before); platform.clearConfigCache();
    const applied = await configureNativeCodingTemplate(h.f.project, { ...request, apply: true }, options, person);
    expect(applied.registry).toEqual(preview.registry); expect(applied.status).toBe('applied');
    expect((await configureNativeCodingTemplate(h.f.project, { ...request, apply: true }, options, person)).status).toBe('unchanged');
    let output = ''; const stdout = new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } });
    expect(await main(['coding', '--json'], { root: h.f.project, env: h.f.env, stdout })).toBe(0);
    expect(JSON.parse(output).profiles[0]).toMatchObject({ runtime: 'subscription', connection: profile.id });
    // Owner 2026-12-06 (kept after REVISE 3999): a consent-only reconnect moves the bound kind onto the rewritten profile in the profile write's own
    // publish; the kind keeps its fields (workspaceDelivery), the template everything but its binding, and `coding` keeps naming the connection.
    type Registry = { kinds: { kind: string; profile: { id: string; version: number }; workspaceDelivery?: string }[]; profiles: { id: string; version: number; parameters: Record<string, unknown> }[] };
    const marked = JSON.parse(await readFile(path, 'utf8')) as { admission: { registry: Registry } };
    marked.admission.registry.kinds[0]!.workspaceDelivery = 'none'; await writeFile(path, JSON.stringify(marked)); platform.clearConfigCache();
    const boundTemplate = (registry: Registry) => registry.profiles.find(row => row.id === registry.kinds[0]!.profile.id && row.version === registry.kinds[0]!.profile.version)!;
    const { worker: oldWorker, ...kept } = boundTemplate(marked.admission.registry).parameters;
    await h.connect('k29-consent', { delegate: ['ai', 'system'] });
    const rebound = JSON.parse(await readFile(path, 'utf8')), current = rebound.provider_invocation_profiles.profiles.find((row: { id: string }) => row.id === profile.id);
    const { worker, ...after } = boundTemplate(rebound.admission.registry).parameters;
    expect(rebound.admission.registry.kinds[0]).toMatchObject({ kind: 'coding', workspaceDelivery: 'none' }); expect(after).toEqual(kept);
    expect(worker).toMatchObject({ ...(oldWorker as object), profileDigest: modelInvocationProfileDigest(current), definition: { delegatedUse: { classes: ['ai', 'system'] } } });
    const ledger = new DatabaseSync(h.f.ledger, { readOnly: true }), writes = (() => { try { return ledger.prepare('SELECT record FROM audit_events').all(); } finally { ledger.close(); } })()
      .map(row => (JSON.parse(String(row['record'])) as { event: { subject: { kind: string; keyPath?: string; commandId?: string; afterDigest?: string } } }).event.subject)
      .filter(subject => subject.kind === 'config-change' && subject.commandId?.startsWith('k29-consent'));
    const pair = ['provider_invocation_profiles', 'admission.registry'].map(keyPath => writes.filter(row => row.keyPath === keyPath).at(-1)!.afterDigest);
    expect(pair[0]).toBeDefined(); expect(pair[1]).toBe(pair[0]); // one governed publish: both changes carry the same resulting layer digest
    // REVISE 4001: the version moves exactly +1 and the response limit only narrows; an existing target id/version with other content refuses the
    // whole write (the template writer's conflict guard), so neither change is published.
    const { consentBindingRegistry } = await import('../../../src/composition/core/model-connect/internal/headless.js');
    type Row = { id: string; version: number; limits: { responseMaxBytes: number }; adapter: { definition: { delegatedUse: object } } };
    const widened = (over: (row: Row) => object = () => ({})) => ({ ...rebound.provider_invocation_profiles, profiles: (rebound.provider_invocation_profiles.profiles as Row[]).map(row => row.id !== profile.id ? row
      : { ...row, version: row.version + 1, adapter: { ...row.adapter, definition: { ...row.adapter.definition, delegatedUse: { ...row.adapter.definition.delegatedUse, classes: ['ai'] } } }, ...over(row) }) });
    const moved = consentBindingRegistry(rebound, widened(), 'scope')!;
    // The old row is the same (scope, id) pair: a same-id profile of another scope listed first does not hide it.
    const elsewhere = { ...structuredClone(rebound), provider_invocation_profiles: { ...rebound.provider_invocation_profiles, profiles: [{ ...current, scopeId: 'other' }, ...rebound.provider_invocation_profiles.profiles] } };
    expect(consentBindingRegistry(elsewhere, { ...widened(), profiles: [{ ...current, scopeId: 'other' }, ...widened().profiles] }, 'scope')).toEqual(moved);
    expect(moved.kinds[0]).toMatchObject({ workspaceDelivery: 'none' });
    expect([consentBindingRegistry(rebound, widened(row => ({ version: row.version + 2 })), 'scope'),
      consentBindingRegistry(rebound, widened(row => ({ limits: { ...row.limits, responseMaxBytes: row.limits.responseMaxBytes + 1 } })), 'scope')]).toEqual([null, null]);
    const target = moved.profiles.find(row => row.id === moved.kinds[0]!.profile.id)!, clash = structuredClone(rebound);
    clash.admission.registry.profiles.push({ ...target, parameters: { ...target.parameters, invocation: { ...(target.parameters['invocation'] as object), cliVersion: '0.0.1' } } });
    let conflict: unknown; try { consentBindingRegistry(clash, widened(), 'scope'); } catch (error) { conflict = error; }
    expect(conflict).toMatchObject({ code: 'CODING_TEMPLATE_KIND_CONFLICT' });
    output = ''; expect(await main(['coding', '--json'], { root: h.f.project, env: h.f.env, stdout })).toBe(0);
    expect(JSON.parse(output).profiles[0]).toMatchObject({ runtime: 'subscription', connection: profile.id });
    // A binding left stale by an older build still names its login's connection (the login rule a Run's pin uses), never "-".
    const staleRegistry = structuredClone(rebound) as { admission: { registry: Registry } };
    (boundTemplate(staleRegistry.admission.registry).parameters['worker'] as { profileDigest: string }).profileDigest = 'f'.repeat(64);
    await writeFile(path, JSON.stringify(staleRegistry)); platform.clearConfigCache();
    output = ''; expect(await main(['coding', '--json'], { root: h.f.project, env: h.f.env, stdout })).toBe(0);
    expect(JSON.parse(output).profiles[0]).toMatchObject({ connection: profile.id });
    // The same login in another scope is never named; a same-scope profile whose catalog binding is not the current one is not provable, so only
    // the login identity is shown.
    const listed = async (value: unknown) => { await writeFile(path, JSON.stringify(value)); platform.clearConfigCache(); output = '';
      expect(await main(['coding', '--json'], { root: h.f.project, env: h.f.env, stdout })).toBe(0); return JSON.parse(output).profiles[0].connection as string; };
    const profilesWith = (rows: unknown[]) => ({ ...staleRegistry, provider_invocation_profiles: { ...rebound.provider_invocation_profiles, profiles: rows } });
    expect(await listed(profilesWith([...rebound.provider_invocation_profiles.profiles, { ...current, id: `${current.id}-other`, scopeId: 'other' }]))).toBe(profile.id);
    expect(await listed(profilesWith([{ ...current, bindingDigest: 'e'.repeat(64) }]))).toBe((worker as { connectionId: string }).connectionId);
    output = ''; expect(await main(['coding'], { root: h.f.project, env: h.f.env, stdout })).toBe(0); expect(output).toContain(`claude · ${h.configDir}`); // the login, never "-"
    // A profile is the pair (scope, id): the same id in another scope, listed first, is never the one named.
    expect(await listed(profilesWith([{ ...current, scopeId: 'other', reference: { ...current.reference, modelId: 'other-model' } }, ...rebound.provider_invocation_profiles.profiles]))).toBe(profile.id);
    await writeFile(path, JSON.stringify(rebound)); platform.clearConfigCache();
    // Owner 2026-12-06 (REVISE 4001): when the pair cannot be one publish, the consent is written alone and the connect's surfaces name the kind
    // left on the older profile with its repair step. (1) A registry write that would need approval: no registry card is opened.
    const notMoved = platform.t('headless.connect.bindingNotMoved', { kind: 'coding', command: `deckent coding template --connection ${profile.id} --kind coding --apply`, condition: platform.t('headless.connect.bindingRepairCondition', {}, 'en') }, 'en');
    const cards = () => { const db = new DatabaseSync(h.f.ledger, { readOnly: true }); try { return db.prepare("SELECT count(*) AS n FROM approvals WHERE subject_kind = 'config-change'").get()!['n']; } finally { db.close(); } };
    // The engine's own decision (registry not allowed outright: the consent goes alone, proven in config-application) stands in here.
    const cardsBefore = cards(), asks = vi.spyOn(ConfigApplication.prototype, 'submitConsentBindings').mockImplementation(function (this: ConfigApplication, input) { return this.submit('set', input); });
    const approvalCase = await h.connect('k29-registry-approval', { delegate: ['ai'] }); asks.mockRestore();
    const afterApproval = JSON.parse(await readFile(path, 'utf8'));
    expect(afterApproval.admission.registry).toEqual(rebound.admission.registry); expect(cards()).toBe(cardsBefore);
    expect(afterApproval.provider_invocation_profiles.profiles.find((row: { id: string }) => row.id === profile.id).adapter.definition.delegatedUse.classes).toEqual(['ai']);
    const approvalFacts = await connectWorkerFacts(await platform.loadConfig(h.f.project, { env: h.f.env }), approvalCase);
    expect(approvalFacts).toMatchObject({ stale: [{ kind: 'coding', targets: [profile.id] }] }); expect(connectBindingNotes(approvalFacts, 'en')).toEqual([notMoved]);
    // (2) The profiles authored in the global layer and the kind in the project: one document per publish, so the same note.
    const globalPath = await platform.resolveGlobalConfigReadPath(h.f.env), globalBefore = await readFile(globalPath, 'utf8').catch(() => '{}');
    const { provider_invocation_profiles: section, ...projectOnly } = afterApproval;
    // The worker's own instructions and limits on the stale template: the repair must keep them (only the binding moves).
    const persona = { id: 'fixture-persona', version: 1, text: 'Fixture persona.' }, staleKind = projectOnly.admission.registry.kinds[0];
    const staleTemplate = projectOnly.admission.registry.profiles.find((row: { id: string; version: number }) => row.id === staleKind.profile.id && row.version === staleKind.profile.version);
    staleTemplate.parameters.invocation.composition = { persona }; staleTemplate.parameters.docker.memoryBytes = 536870912;
    await mkdir(dirname(globalPath), { recursive: true }); await writeFile(globalPath, JSON.stringify({ ...JSON.parse(globalBefore), provider_invocation_profiles: section }));
    await writeFile(path, JSON.stringify(projectOnly)); platform.clearConfigCache();
    const crossLayer = await h.connect('k29-global', { delegate: ['ai', 'system'] });
    expect(JSON.parse(await readFile(globalPath, 'utf8')).provider_invocation_profiles.profiles.find((row: { id: string }) => row.id === profile.id).adapter.definition.delegatedUse.classes).toEqual(['ai', 'system']);
    const crossFacts = await connectWorkerFacts(await platform.loadConfig(h.f.project, { env: h.f.env }), crossLayer);
    expect(crossFacts).toMatchObject({ stale: [{ kind: 'coding', targets: [profile.id] }] }); expect(crossFacts.stale![0]).not.toHaveProperty('elsewhere');
    // The repair command follows the writer's scope rule: the service identity's scope first, then the terminal's.
    const loaded = await platform.loadConfig(h.f.project, { env: h.f.env }) as Record<string, unknown> & { service: { identity: object | null }; terminal: object };
    const scoped = (identity: string, terminal: string) => ({ ...loaded, service: { ...loaded.service, identity: { ...loaded.service.identity, scopeId: identity } }, terminal: { ...loaded.terminal, scopeId: terminal } });
    expect((await connectWorkerFacts(scoped('scope', 'other'), crossLayer)).stale![0]).not.toHaveProperty('elsewhere');
    expect((await connectWorkerFacts(scoped('other', 'scope'), crossLayer)).stale![0]).toMatchObject({ elsewhere: true, scope: 'scope' }); expect(connectBindingNotes(crossFacts, 'tr')[0]).toContain(`--connection ${profile.id} --kind coding --apply`);
    // The named repair moves only the binding: the kind keeps its fields, the template its persona and limits; the note then disappears.
    await configureNativeCodingTemplate(h.f.project, { provider: 'claude', kind: 'coding', connection: profile.id, apply: true }, options, person);
    const repaired = JSON.parse(await readFile(path, 'utf8')) as { admission: { registry: Registry } };
    // Repeating the repair writes nothing: same kind reference, template and registry revision.
    expect(await configureNativeCodingTemplate(h.f.project, { provider: 'claude', kind: 'coding', connection: profile.id, apply: true }, options, person)).toMatchObject({ status: 'unchanged', write: null });
    expect(JSON.parse(await readFile(path, 'utf8')).admission.registry).toEqual(repaired.admission.registry);
    expect(repaired.admission.registry.kinds[0]).toMatchObject({ kind: 'coding', workspaceDelivery: 'none' });
    expect(boundTemplate(repaired.admission.registry).parameters).toMatchObject({ invocation: { composition: { persona } }, docker: { memoryBytes: 536870912 } });
    expect(await connectWorkerFacts(await platform.loadConfig(h.f.project, { env: h.f.env }), crossLayer)).toMatchObject({ stale: [] });
    await writeFile(globalPath, globalBefore); await writeFile(path, JSON.stringify(rebound)); platform.clearConfigCache();
    // The table keeps the CLI label and the subscription list shows the reusable id; R8b: `--connection` alone names the provider.
    const host = { workerCliOf: (family: string) => adapters.nativeCliAgent(family)?.id ?? null, configureCodingTemplate: configureNativeCodingTemplate,
      readHeadlessLogins: readConfiguredHeadlessLogins, inspectModelActivation: inspectConfiguredModelActivation };
    // Through the real CLI host the table names the CLI only (the bound model is an anchor); the scope's active worker models follow it.
    const real = (await import('#composition/core/cli/internal/host.js')).createCliHost({ root: h.f.project, locale: 'en', signal: new AbortController().signal });
    output = ''; expect(await main(['coding'], { ...real, root: h.f.project, env: h.f.env, stdout })).toBe(0);
    expect(output.split('\n').find(line => line.startsWith('coding '))).toMatch(/token-free\)\s+claude\s*$/u); expect(output).toContain(`--connection ${profile.id}`);
    expect(output).toContain('CLI pinned when set up'); // walk A5: the template's pinned version, not the toolchains' newest
    expect(output).toMatch(/^Coding work runs on your subscription\. Active worker models in this scope: claude-cli-subscription\/[^,\s]+\.$/mu);
    expect(output).toContain('Governed chat and workers are not ready');
    expect(output).toContain('deckent models login --connection claude-cli-subscription');
    output = ''; expect(await main(['coding', 'template', '--connection', profile.id, '--kind', 'coding', '--preview', '--json'], { root: h.f.project, env: h.f.env, stdout, ...host })).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ status: 'unchanged', connection: profile.id });
    // KG7 F3: `coding template` names the connection from the same worker binding `coding` lists.
    output = ''; expect(await main(['coding', 'template', '--connection', profile.id, '--kind', 'coding', '--preview'], { root: h.f.project, env: h.f.env, stdout, ...host })).toBe(0);
    expect(output).toContain(`claude · ${profile.reference.modelId}`);
    // Owner 2026-11-08: the kind no longer returns to a Claude Docker template; the refusal is typed and names the tokenless binding.
    for (const back of [{ apply: false }, { discovery: 'repository', apply: true }]) await expect(configureNativeCodingTemplate(h.f.project, { provider: 'claude', kind: 'coding', detach: true, ...back }, options, person))
      .rejects.toMatchObject({ code: 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE', message: expect.stringContaining('--connection') });
    const stable = await readFile(path, 'utf8');
    await expect(adapters.withMcpPrincipal(() => configureNativeCodingTemplate(h.f.project, { ...request, apply: true }, options))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(path, 'utf8')).toBe(stable);
    for (const connection of ['missing', profile.id]) {
      if (connection === profile.id) { delete profile.adapter.definition.sourceBinding; config.provider_invocation_profiles.profiles = [profile]; await writeFile(path, JSON.stringify(config)); platform.clearConfigCache(); }
      await expect(configureNativeCodingTemplate(h.f.project, { ...request, connection }, options, person)).rejects.toMatchObject({ code: 'NATIVE_AGENT_RECONNECT_REQUIRED' });
    }
    const unsupported = { ...profile, protocol: { family: 'cursor-agent-stream-json', version: 'v1' } };
    config.provider_invocation_profiles.profiles = [unsupported]; await writeFile(path, JSON.stringify(config)); platform.clearConfigCache();
    const unsupportedBefore = await readFile(path, 'utf8');
    await expect(configureNativeCodingTemplate(h.f.project, request, options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_CONNECTION_UNSUPPORTED' });
    expect(await readFile(path, 'utf8')).toBe(unsupportedBefore);
  });

  it('CARD-156: coding diagnoses a profile in its own authorized scope even without a terminal scope', async () => {
    const h = await harness(null);
    const connected = await h.connect('coding-scope');
    expect(connected.status).toBe('connected');
    const path = join(h.f.project, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
    const profile = parseModelInvocationProfile(await h.profile());
    const activation = vi.fn(inspectConfiguredModelActivation);
    let output = '';
    const stdout = new Writable({ write(chunk, _encoding, done) { output += String(chunk); done(); } });
    const context = { root: h.f.project, env: h.f.env, stdout, inspectModelActivation: activation, readHeadlessLogins: readConfiguredHeadlessLogins };
    for (const terminalScope of ['other-scope', undefined]) {
      await writeFile(path, JSON.stringify({ ...config, terminal: terminalScope ? { scopeId: terminalScope } : undefined }));
      platform.clearConfigCache();
      output = ''; expect(await main(['coding', '--json'], context)).toBe(0);
      expect.soft(JSON.parse(output).connections).toContainEqual(expect.objectContaining({ id: profile.id, scopeId: 'scope', governedUse: 'outside-installation' }));
      output = ''; expect(await main(['coding', '--lang', 'en'], context)).toBe(0);
      expect.soft(output).toContain('Governed chat and workers are not ready because the sign-in folder is outside deckent’s state.');
      expect.soft(output).toContain('deckent models login --connection claude-cli-subscription without --config-dir');
      output = ''; expect(await main(['coding', '--lang', 'tr'], context)).toBe(0);
      expect.soft(output).toContain('Giriş klasörü deckent durum dizininin dışında olduğu için yönetilen sohbet ve işçiler hazır değil.');
      expect.soft(output).toContain('deckent models login --connection claude-cli-subscription komutunu çalıştırın.');
    }
    expect.soft(activation).toHaveBeenCalledWith(h.f.project, { schemaVersion: 1, scopeId: 'scope', reference: profile.reference }, expect.anything());
    activation.mockRejectedValue(new Error('POLICY_DENIED'));
    output = ''; expect(await main(['coding', '--json'], context)).toBe(0);
    expect.soft(JSON.parse(output).connections).toContainEqual(expect.objectContaining({ id: profile.id, scopeId: 'scope', governedUse: 'unverified' }));
    output = ''; expect(await main(['coding', '--lang', 'en'], context)).toBe(0);
    expect.soft(output).toContain('Governed readiness could not be checked in scope scope.');
    output = ''; expect(await main(['coding', '--lang', 'tr'], context)).toBe(0);
    expect.soft(output).toContain('scope kapsamında yönetilen kullanımın hazır olup olmadığı doğrulanamadı.');
  });

  it('K29: Codex connection selects its registry capability and refuses a different provider without writing', async () => {
    const h = await harness(null), configDir = join(platform.globalStateRoot(h.f.env)!, 'codex-k29'), path = join(h.f.project, '.deckent/config.json');
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    const executable = await writeFakeCodexCli(join(h.f.data, 'bin'), { logPath: join(configDir, 'config.toml') });
    // This fixture later removes the legacy resource to simulate an installation predating login ownership.
    // A real current binding must never be reclaimed after its resource is deleted.
    const legacy = vi.spyOn(adapters, 'workerLogin').mockReturnValue(null);
    await connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId: 'codex-k29', scopeId: 'scope', connection: 'codex-cli-subscription',
      model: { nativeId: codexSeed.recommendedActivations[0]!.modelIds[0]! }, cli: { executable, configDir }, delegate: ['ai', 'system'] }, { env: h.f.env });
    legacy.mockRestore();
    const config = JSON.parse(await readFile(path, 'utf8')), profile = config.provider_invocation_profiles.profiles.find((row: { protocol: { family: string } }) => row.protocol.family === CODEX_FAMILY);
    const docker = { imageId: `sha256:${'b'.repeat(64)}`, memoryBytes: 268435456, cpus: 1, pids: 64, logMaxSizeKiB: 64, logMaxFiles: 2,
      tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
    const template = adapters.createNativeCodingTemplate(docker, { provider: 'codex', cliVersion: 'codex-cli 9.1.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' });
    config.terminal.scopeId = 'scope';
    config.execution = { docker: { ...docker, executable: 'docker' }, git: { gitExecutable: 'git', timeoutMs: 5000 } };
    config.admission = { poolId: 'k29-pool', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: { schemaVersion: 1, revision: 'k29-codex', profiles: [template],
      kinds: [{ kind: 'coding', profile: { id: template.id, version: template.version } }], evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] } };
    await writeFile(path, JSON.stringify(config)); platform.clearConfigCache();
    const before = await readFile(path, 'utf8'), request = { provider: 'codex', kind: 'coding', connection: profile.id, apply: false }, options = { env: h.f.env };
    const result = await configureNativeCodingTemplate(h.f.project, request, options);
    expect(result.profile.adapter.version).toBe(2); expect(result.profile.parameters['worker']).toMatchObject({ protocolFamily: CODEX_FAMILY, definition: profile.adapter.definition });
    await expect(configureNativeCodingTemplate(h.f.project, { ...request, provider: 'claude' }, options)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_CONNECTION_UNSUPPORTED' });
    expect(await readFile(path, 'utf8')).toBe(before);
    // R8b (owner D1): without Docker the first registry comes from the connection alone (its CLI floor, no image, no detection container);
    // a plain Docker registry without an image stays refused.
    config.execution = { git: { gitExecutable: 'git', timeoutMs: 5000 } }; delete config.admission; await writeFile(path, JSON.stringify(config)); platform.clearConfigCache();
    // NF-2: onboarding's "use my subscription" answer, once the Git setting is written, proposes the first kind from that connection (it read Docker-only facts).
    const answers = { 'work:kind': { connection: profile.id } }, wired = configuredSetup({ listIdentityProfiles, inspectPolicyTemplate, inspectWorkerReadiness: inspectConfiguredWorkerReadiness });
    const observed = await wired.observeSetup(h.f.project, { ...options, person: true, answers });
    expect(planSetup(observed.observation, { schemaVersion: 2, values: answers }, observed.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind'))
      .toMatchObject({ state: 'ready', operation: { id: 'work.registry', input: { connection: profile.id, provider: 'codex' } } });
    const person = { witness: { attest: async () => true } }, init = { schemaVersion: 1, scopeId: 'scope', provider: 'codex', kind: 'coding', poolId: 'k29-pool', executionSlots: 1, inFlightSlots: 1, apply: true };
    await expect(initializeNativeCodingRegistry(h.f.project, init, options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_IMAGE_REQUIRED' });
    // Owner 2026-12-06: on an install without `execution`, the connected kind's witnessed apply also writes the Git-only setting /setup writes, in one publish.
    const { execution: _gitOnly, ...noExecution } = config; void _gitOnly; await writeFile(path, JSON.stringify(noExecution)); platform.clearConfigCache();
    const noDocker = { ...person, detect: async () => { throw new Error('no detection without Docker'); } }, unbound = await readFile(path, 'utf8');
    // Without a detectable Git nothing is written (not a registry alone reported applied); the surface names the person step.
    await expect(initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id }, options, { ...noDocker, git: async () => null }))
      .rejects.toMatchObject({ code: 'EXECUTION_NOT_CONFIGURED', params: { reason: 'git-missing' } });
    expect(await readFile(path, 'utf8')).toBe(unbound);
    expect((await initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id, apply: false }, options, noDocker)).execution)
      .toEqual({ git: { gitExecutable: expect.stringMatching(/\/git$/u) } });
    // Owner 2026-12-06 (153): an apply without the person's witness (an AI or MCP actor) writes neither the binding nor any worker activation.
    const channelActivation = async () => (await inspectConfiguredModelCatalog(h.f.project, { schemaVersion: 1, scopeId: 'scope', channelId: codexSeed.providers[0]!.id }, options))
      .channels.find(row => row.channelId === codexSeed.providers[0]!.id)?.activation ?? null;
    // B2/R1: a ledger with no login resource yet (an attached project's own) follows chat's one first-use rule: no write without the witness,
    // a preview names the connection, and the witnessed apply binds the resource whose key the template records.
    const resources = () => { const db = new DatabaseSync(h.f.ledger, { readOnly: true }); try { return db.prepare('SELECT resource_key FROM capacity_resources').all().map(row => String(row['resource_key'])); } finally { db.close(); } };
    { const db = new DatabaseSync(h.f.ledger); try { db.exec(`DROP TRIGGER capacity_resources_no_delete; DELETE FROM capacity_resources;
      CREATE TRIGGER capacity_resources_no_delete BEFORE DELETE ON capacity_resources BEGIN SELECT RAISE(ABORT,'immutable capacity resource'); END;`); } finally { db.close(); } }
    await expect(initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id }, options, { ...noDocker, witness: { attest: async () => false } })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await channelActivation()).toBeNull(); expect(resources()).toEqual([]);
    expect(await initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id, apply: false }, options, noDocker)).toMatchObject({ status: 'preview' }); expect(resources()).toEqual([]);
    // REVISE 4003: the same login connected in another scope is never activated from this scope's card.
    const withOther = JSON.parse(await readFile(path, 'utf8'));
    withOther.provider_invocation_profiles.profiles.push({ ...profile, scopeId: 'other' }); await writeFile(path, JSON.stringify(withOther)); platform.clearConfigCache();
    const connects = vi.spyOn(modelConnect, 'connectConfiguredModel');
    const first = await initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id }, options, noDocker);
    expect(first.status).toBe('applied'); expect(first.profile.parameters['docker']).not.toHaveProperty('imageId');
    expect(resources()).toEqual([(first.profile.parameters['worker'] as { resourceKey: string }).resourceKey]);
    // Owner 2026-12-06 (activation, 139): binding the kind to the connection also turns that login's connected model on for workers, through connect.
    expect(first).toMatchObject({ workerActivation: { status: 'written', written: 1, targets: 1 } }); expect(await channelActivation()).toMatchObject({ state: 'active' });
    expect(connects.mock.calls.map(call => call[1].scopeId)).toEqual(['scope']); connects.mockRestore();
    const { provider_invocation_profiles: otherRemoved } = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), provider_invocation_profiles: { ...otherRemoved,
      profiles: otherRemoved.profiles.filter((row: { scopeId: string }) => row.scopeId !== 'other') } })); platform.clearConfigCache();
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ execution: first.execution, admission: { registry: first.registry } });
    // A current binding whose Git setting is missing (unset after the apply) is still work: written, never reported "current" over it.
    const { execution: _written, ...bare } = JSON.parse(await readFile(path, 'utf8')); void _written; await writeFile(path, JSON.stringify(bare)); platform.clearConfigCache();
    expect(await initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id, apply: false }, options, noDocker)).toMatchObject({ status: 'preview', execution: first.execution });
    expect(await initializeNativeCodingRegistry(h.f.project, { ...init, connection: profile.id }, options, noDocker)).toMatchObject({ status: 'applied', execution: first.execution });
    expect(JSON.parse(await readFile(path, 'utf8')).execution).toEqual(first.execution);
    const proved = (JSON.parse(await readFile(join(profile.adapter.definition.stateDir, 'preflight.json'), 'utf8')) as { version: string }).version;
    expect(proved).not.toBe(profile.adapter.definition.minCliVersion); expect(first.profile.parameters['invocation']).toMatchObject({ cliVersion: proved, discovery: { mode: 'disabled' } });
    expect((await configureNativeCodingTemplate(h.f.project, { ...request, kind: 'review', apply: true }, options, person)).registry.kinds.map(row => row.kind)).toEqual(['coding', 'review']);
    // Owner 2026-12-06, the #192 order on these `init registry` / template kinds: consent-only reconnects (system only, then ai,system) move every
    // kind bound to the rewritten Codex profile onto it in the same connect.
    for (const [commandId, delegate] of [['codex-system', ['system']], ['codex-widen', ['ai', 'system']]] as const) {
      await connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId, scopeId: 'scope', connection: 'codex-cli-subscription',
        model: { nativeId: codexSeed.recommendedActivations[0]!.modelIds[0]! }, cli: { executable, configDir }, delegate: [...delegate] }, options);
      const reread = JSON.parse(await readFile(path, 'utf8')) as { provider_invocation_profiles: { profiles: { id: string }[] }; admission: { registry: { kinds: { profile: { id: string; version: number } }[];
        profiles: { id: string; version: number; parameters: { worker: { profileDigest: string; definition: { delegatedUse: { classes: string[] } } } } }[] } } };
      const digest = modelInvocationProfileDigest(reread.provider_invocation_profiles.profiles.find(row => row.id === profile.id));
      const bound = reread.admission.registry.kinds.map(kind => reread.admission.registry.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version)!.parameters.worker);
      expect(bound.map(row => [row.profileDigest, row.definition.delegatedUse.classes])).toEqual([[digest, delegate], [digest, delegate]]);
    }
    // A connect that returns normally is not "on": an approval still pending or the worker gate's own blocker is the outcome the person sees.
    const later = vi.spyOn(modelConnect, 'connectConfiguredModel');
    later.mockResolvedValueOnce({ status: 'approval-pending', approval: { approvalId: 'approval-4003', keyPath: 'provider_catalog', layer: 'project' } } as never);
    const reference = `${profile.reference.providerId}@${profile.reference.providerVersion}/${profile.reference.modelId}@${profile.reference.modelVersion}`;
    const pending = (await configureNativeCodingTemplate(h.f.project, { ...request, kind: 'pending', apply: true }, options, person)).workerActivation!;
    // REVISE 4007: the person gets the approval, the target and the exact continuing connect (same request and command id, so the same approval applies).
    expect(pending).toEqual({ status: 'approval-pending', written: 0, targets: 1, results: [{ reference, status: 'approval-pending', approvalId: 'approval-4003',
      continuation: ['deckent', 'models', 'connect', '--scope', 'scope', '--connection', profile.reference.providerId, '--reference', reference, '--executable', executable,
        '--config-dir', configDir, '--command-id', later.mock.calls[0]![1].commandId] }] });
    later.mockResolvedValueOnce({ status: 'connected', worker: 'image-required' } as never);
    expect((await configureNativeCodingTemplate(h.f.project, { ...request, kind: 'gated', apply: true }, options, person)).workerActivation)
      .toEqual({ status: 'blocked', written: 0, targets: 1, results: [{ reference, status: 'blocked', code: 'image-required' }] });
    // REVISE 4011: each bind operation has its own id (derived per model from it): a later bind of the same login and model never reuses a finished receipt.
    expect(later.mock.calls[1]![1].commandId).not.toBe(later.mock.calls[0]![1].commandId); expect(later.mock.calls[0]![1].commandId).toMatch(/^bind-worker-[a-f0-9]{64}$/u);
    later.mockRestore();
    // A kind bound by `init registry --connection` on an install without `execution`: /setup offers the Git setting, not the Docker image route.
    const bound = JSON.parse(await readFile(path, 'utf8')), { execution: _git, ...unset } = bound; void _git;
    await writeFile(path, JSON.stringify(unset)); platform.clearConfigCache();
    const repaired = await wired.observeSetup(h.f.project, { ...options, person: true });
    const repairs = planSetup(repaired.observation, { schemaVersion: 2, values: {} }, repaired.registry, { phase: 'onboarding' }).stages;
    expect(repairs.find(row => row.id === 'execution:worker')).toMatchObject({ state: 'done', reason: { code: 'setup.execution.workerConnection' } });
    expect(repairs.find(row => row.id === 'execution:worker-settings')).toMatchObject({ state: 'ready',
      operation: { id: 'config.set', input: { keyPath: 'execution', value: { git: { gitExecutable: expect.any(String) } } } } });
    expect((await configureNativeCodingTemplate(h.f.project, { ...request, kind: 'repair' }, options)).execution).toEqual({ git: { gitExecutable: expect.stringMatching(/\/git$/u) } });
    // The missing setting is work even when the binding is already in place: neither command reports "current"/"unchanged" over it.
    const same = await configureNativeCodingTemplate(h.f.project, request, options);
    expect(same).toMatchObject({ status: 'preview', execution: { git: {} } });
    // The approved proposal binds the Git value too: another Git at apply time is a changed proposal (re-preview), and nothing is written.
    await expect(configureNativeCodingTemplate(h.f.project, { ...request, apply: true, digest: same.digest }, options, { ...person, git: async () => '/opt/other/git' }))
      .rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'coding-template-proposal-changed' } });
    expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('execution');
    await writeFile(path, JSON.stringify(bound)); platform.clearConfigCache();
    // The registered coding kind can run on its connected model without activating the small candidate.
    expect(await inspectConfiguredWorkerReadiness(h.f.project, 'scope', options, 'coding')).toMatchObject({ ready: true });
    const coding = await wired.observeSetup(h.f.project, { ...options, person: true });
    const stages = planSetup(coding.observation, { schemaVersion: 2, values: {} }, coding.registry, { phase: 'onboarding' }).stages;
    expect(stages.find(row => row.id === 'work:kind')?.state).toBe('done');
    expect(stages.find(row => row.id === 'work:pool')?.reason.code).not.toBe('setup.work.workerMissing');
    for (const state of ['outside-run-state', 'unverified'] as const) {
      const custody = vi.spyOn(platform, 'inspectNativeStateCustody').mockResolvedValue(state);
      try { await expect.soft(inspectConfiguredWorkerReadiness(h.f.project, 'scope', options, 'coding')).resolves.toMatchObject({ ready: true }); }
      finally { custody.mockRestore(); }
    }
    const observedSeal = vi.spyOn(adapters, 'readWorkerExecutionForDisplay').mockImplementation(async active => ({
      schemaVersion: 1, capability: 'NativeAgentExecution', executable, ownerUid: process.getuid!(), cliVersion: '1.2.3',
      profileDigest: modelInvocationProfileDigest(active), flagSetDigest: adapters.nativeAgentFlagSetDigest(adapters.nativeCliAgent(CODEX_FAMILY)!) }));
    const evidence = vi.spyOn(adapters, 'nativeWorkerEvidenceFile').mockImplementation(() => ({
      read: async () => ({ schemaVersion: 1, target: { scopeId: 'scope', reference: profile.reference,
        connectionId: (first.profile.parameters['worker'] as { connectionId: string }).connectionId, execution: await observedSeal.mock.results.at(-1)!.value },
      attemptId: 'refused-attempt', checkedAtMs: 1, verdict: { state: 'refused', reason: 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED' } }),
      claim: vi.fn(), write: vi.fn(),
    }));
    try {
      const refused = await inspectConfiguredWorkerReadiness(h.f.project, 'scope', options, 'coding');
      expect(refused).toMatchObject({ ready: false, code: 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED', cli: ['codex', 'update'] });
      const setup = await wired.observeSetup(h.f.project, { ...options, person: true });
      expect(planSetup(setup.observation, { schemaVersion: 2, values: {} }, setup.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind'))
        .toMatchObject({ state: 'blocked', reason: { code: 'setup.work.workerMissing', params: { code: refused!.code } }, cli: refused!.cli });
    } finally { observedSeal.mockRestore(); evidence.mockRestore(); }
    // A registry explicitly binding coding to small still needs that candidate. Keep the negative role and consent cases on this policy.
    bound.admission.registry.workClasses = { schemaVersion: 2, revision: 'small-coding',
      classes: [{ id: 'local', defaultEffort: 'high', acceptanceProfile: workClasses.classes[0]!.acceptanceProfile }],
      bindings: [{ kind: 'coding', classId: 'small', override: { previousClassId: 'feature' } }] };
    await writeFile(path, JSON.stringify(bound)); platform.clearConfigCache();
    const observedWorker = await wired.observeSetup(h.f.project, { ...options, person: true });
    const stage = planSetup(observedWorker.observation, { schemaVersion: 2, values: {} }, observedWorker.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')!;
    expect(stage.state).toBe('blocked');
    expect(stage.reason.code).toBe('setup.work.workerMissing');
    // Owner 139: the repair is connecting the existing sign-in again, never a model the person did not choose.
    const smallModel = 'gpt-6-luna';
    expect(stage.cli).toEqual(['deckent', 'models', 'connect', '--scope', 'scope', '--connection', codexSeed.providers[0]!.id]);
    expect(setupMessage(stage.reason.code, stage.reason.params, 'en')).toContain('/provider → your subscription → Connect the existing sign-in');
    const beforeRead = await readFile(path, 'utf8');
    const catalogBefore = await inspectConfiguredModelCatalog(h.f.project, { schemaVersion: 1, scopeId: 'scope' }, options);
    await wired.observeSetup(h.f.project, options);
    expect(await readFile(path, 'utf8')).toBe(beforeRead);
    expect(await inspectConfiguredModelCatalog(h.f.project, { schemaVersion: 1, scopeId: 'scope' }, options)).toEqual(catalogBefore);
    await connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId: 'd2-reconnect', scopeId: 'scope', connection: stage.cli![6]!,
      model: { nativeId: smallModel }, cli: { executable, configDir } }, options);
    const ready = await wired.observeSetup(h.f.project, options);
    expect(planSetup(ready.observation, { schemaVersion: 2, values: {} }, ready.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')).toMatchObject({ state: 'done' });
    // #192 gap 2: a consent without `ai` is not "ready" (a worker would be refused); readiness names the consent step, keeping `system`.
    const consent = (delegate: ('ai' | 'system')[]) => connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId: `d2-consent-${delegate.join('-')}`, scopeId: 'scope',
      connection: stage.cli![6]!, model: { nativeId: smallModel }, cli: { executable, configDir }, delegate }, options);
    await consent(['system']);
    const systemOnly = await wired.observeSetup(h.f.project, options);
    expect(planSetup(systemOnly.observation, { schemaVersion: 2, values: {} }, systemOnly.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')).toMatchObject({ state: 'blocked',
      reason: { params: { code: 'HEADLESS_DELEGATION_REFUSED' } }, cli: ['deckent', 'models', 'connect', '--scope', 'scope', '--connection', stage.cli![6], '--model', smallModel,
        '--executable', executable, '--config-dir', configDir, '--delegate', 'ai,system'] });
    await consent(['ai', 'system']);
    // F4 (BeUser A3): the bound model the kind runs needs `ai` too; the repair names that model, never only the small candidate.
    const boundModel = codexSeed.recommendedActivations[0]!.modelIds[0]!;
    expect(boundModel).not.toBe(smallModel);
    const boundConsent = (delegate: ('ai' | 'system')[]) => connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId: `f4-bound-${delegate.join('-')}`, scopeId: 'scope',
      connection: stage.cli![6]!, model: { nativeId: boundModel }, cli: { executable, configDir }, delegate }, options);
    await boundConsent(['system']);
    const boundOnly = await wired.observeSetup(h.f.project, options);
    expect(planSetup(boundOnly.observation, { schemaVersion: 2, values: {} }, boundOnly.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')).toMatchObject({ state: 'blocked',
      reason: { params: { code: 'HEADLESS_DELEGATION_REFUSED' } }, cli: ['deckent', 'models', 'connect', '--scope', 'scope', '--connection', stage.cli![6], '--model', boundModel,
        '--executable', executable, '--config-dir', configDir, '--delegate', 'ai,system'] });
    await boundConsent(['ai', 'system']);
    // REVISE 4011: one waiting model does not stop the others: every selected target reaches its own result, and each open one keeps its own step.
    const both = vi.spyOn(modelConnect, 'connectConfiguredModel');
    both.mockResolvedValueOnce({ status: 'approval-pending', approval: { approvalId: 'approval-4011', keyPath: 'provider_catalog', layer: 'project' } } as never);
    const multi = (await configureNativeCodingTemplate(h.f.project, { ...request, kind: 'multi', apply: true }, options, person)).workerActivation!;
    expect(both).toHaveBeenCalledTimes(2); both.mockRestore();
    expect(multi).toMatchObject({ status: 'approval-pending', targets: 2, results: [{ status: 'approval-pending', approvalId: 'approval-4011' }, { status: expect.stringMatching(/^(written|present)$/u) }] });
    // An active small model without its worker role needs a role decision, not another reconnect.
    const role = CORE_MODEL_ROLES.models.find(row => row.channelId === stage.cli![6] && row.modelId === smallModel)!;
    const rolePath = await platform.resolveGlobalConfigReadPath(h.f.env), globalBefore = await readFile(rolePath, 'utf8').catch(() => '{}');
    await mkdir(join(rolePath, '..'), { recursive: true });
    await writeFile(rolePath, JSON.stringify({ ...JSON.parse(globalBefore), model_roles: { schemaVersion: 1, overlays: [{ schemaVersion: 1, revision: 'd2-no-worker-role', roles: [], exceptions: [],
      models: [{ ...role, roles: role.roles.filter(value => value !== WORK_CLASS_WORKER_ROLE), version: role.version + 1, override: { previousVersion: role.version } }] }] } })); platform.clearConfigCache();
    const withoutRole = await wired.observeSetup(h.f.project, options);
    const missingRole = planSetup(withoutRole.observation, { schemaVersion: 2, values: {} }, withoutRole.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')!;
    expect(setupMessage(missingRole.reason.code, missingRole.reason.params, 'en')).toContain('does not allow the worker role');
    expect(setupMessage(missingRole.reason.code, missingRole.reason.params, 'tr')).toContain('çalışan rolüne izin vermiyor');
    const unreadable = await configuredSetup({ listIdentityProfiles, inspectPolicyTemplate, inspectWorkerReadiness: async () => { throw new Error('unreadable'); } }).observeSetup(h.f.project, options);
    const unknown = planSetup(unreadable.observation, { schemaVersion: 2, values: {} }, unreadable.registry, { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')!;
    expect(unknown).toMatchObject({ state: 'blocked', reason: { code: 'setup.work.workerUnknown' } });
    expect(platform.messageText(unknown.reason.code, 'en', unknown.reason.params)).toBe('First worker readiness could not be read.');
    expect(missingRole.state).toBe('blocked'); expect(missingRole.reason.params).toMatchObject({ code: 'WORKER_MODEL_ROLE_REFUSED' });
    expect(missingRole.cli).toEqual(['deckent', 'models', 'roles', 'set', '--scope', 'scope', '--channel', role.channelId, '--model', role.modelId, '--tier', '<tier>', '--roles', '<roles>']);
    await writeFile(rolePath, globalBefore); platform.clearConfigCache();

  });

  it('S3-5/A62: connects without a preview switch; subscription text chat streams, carries history and Esc cancels in the built terminal', async () => {
    expect(textOnlyModelInvocationRequest({ model: 'fixture', max_completion_tokens: 1, messages: [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'raw role input' }] })['messages']).toEqual([{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'raw role input' }]);
    expect(adapters.terminalTextChatFamilies).toContain(seed.providers[0]!.channel.protocolFamily);
    expect(adapters.terminalTextChatFamilies).toContain(CODEX_FAMILY);
    for (const preview of [null, false]) {
      const h = await harness(preview);
      await expect(h.connect('c-1')).resolves.toMatchObject({ status: 'connected' });
      expect(await h.spawns()).toEqual(expect.arrayContaining(['version', 'help', 'auth'])); expect(await h.profile()).toBeDefined();
      const reference = { providerId: seed.providers[0]!.id, providerVersion: seed.providers[0]!.version,
        modelId: seed.providers[0]!.models.find(model => model.nativeId === nativeId)!.id, modelVersion: 1 };
      await expect(inspectConfiguredModelReadiness(h.f.project, 'scope', reference, { env: h.f.env })).resolves.toMatchObject({ refreshRequired: false, command: { nativeRequest: { stream: false, messages: [{ role: 'system', content: '' }, { role: 'user', content: ' ' }] } } });
      if (preview !== null) continue;
      const configPath = join(h.f.project, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
      delete config.provider_spending;
      config.terminal.chat.reference = reference;
      config.provider_invocation_profiles.profiles = config.provider_invocation_profiles.profiles.filter((profile: Profile) => profile.adapter.id === 'native-cli-headless');
      await writeFile(configPath, JSON.stringify(config)); platform.clearConfigCache();
      const complete = (text: string) => [{ line: initLine({ model: nativeId }) }, { line: assistantLine(text, nativeId) },
        { line: rateLimitLine() }, { line: resultLine(text, {}, nativeId) }];
      await writeFakeCli(join(h.f.data, 'bin'), { logPath: join(h.configDir, '.claude.json'), initCwd: 'actual', stepsByCall: [
        complete('CLAUDE-CHAT-FIRST'), [{ line: initLine({ model: nativeId }) }, { line: assistantLine('CLAUDE-CHAT-WAIT', nativeId) }, { hang: true }],
        complete('CLAUDE-CHAT-SECOND'), [{ line: initLine({ model: nativeId }) }, { line: rateLimitLine('rejected') }],
      ] });
      expect((await inspectConfiguredInvocableModels(h.f.project, 'scope', { env: h.f.env })).models.find(model => model.reference.providerId === reference.providerId && model.reference.modelId === reference.modelId)?.availability).toEqual({ invocable: true, reason: null });
      // Not a first-run test: onboarding is settled through the product's deferral store, so no setup or welcome card takes the steps' keys.
      await settleOnboarding(platform.resolveProductLayout({ projectRoot: h.f.project, root: h.f.data }));
      await h.f.start();
      const cli = resolve('dist/composition/core/cli/internal/entry.js');
      const env = personEnv({ ...h.f.env, TERM: 'xterm-256color', NO_COLOR: '1', DECKENT_LANGUAGE: 'en' });
      for (const locale of ['en', 'tr'] as const) {
        const reason = locale === 'en' ? 'Governed chat and workers are not ready' : 'yönetilen sohbet ve işçiler hazır değil';
        for (const action of ['status', 'chat-plan']) {
          const view = await promisify(execFile)(process.execPath, [cli, 'terminal', action, '--scope', 'scope', '--lang', locale], { cwd: h.f.project, env });
          expect(view.stdout).toContain(reason);
          expect(view.stdout).toContain('deckent models login --connection claude-cli-subscription');
        }
      }
      // The PTY wraps long notices; wait for the catalog's first sentence, including the fixture's window.
      const quota = platform.t('headless.chat.quota', { window: platform.t('headless.chat.quotaWindow.five_hour', {}, 'en') }, 'en').split('. ')[0]!;
      const outside = 'Governed chat and workers are not ready';
      const steps = [[outside, '/model\r'], ['Claude subscription ›', '\r', 'fresh'], ['readiness unknown', '\u001b', 'fresh'], ['Claude subscription ›', '\u001b', 'fresh'],
        ['Ready', '/provider\r', 'fresh'], ['deckent never reads, copies or shares it.', '\u001b'], ['Ready', 'first hello\r', 'fresh'], ['CLAUDE-CHAT-FIRST', 'wait please\r'],
        ['CLAUDE-CHAT-WAIT', '\u001b'], ['cancelled (model response)', 'remember first hello\r'],
        ['CLAUDE-CHAT-SECOND', 'quota please\r'], [quota, '/exit\r', 'fresh']];
      const { stdout } = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli, 'terminal', 'workline', '--scope', 'scope']),
        JSON.stringify(steps), 'tty', 'until-exit'], { cwd: h.f.project, env,
        timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
      const result = JSON.parse(stdout) as { status?: number; timeout?: string; output: string };
      console.info('A62 Claude text chat PTY:', JSON.stringify(result));
      expect(result.timeout, result.output).toBeUndefined(); expect(result.status, result.output).toBe(0);
      expect(result.output).not.toContain('Set a budget');
      const calls = (await readFile(join(h.configDir, '.claude.json'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(entry => entry.mode === 'call') as { stdin: string; argv: string[] }[];
      expect(calls).toHaveLength(4);
      expect(calls[2]!.stdin).toContain('first hello'); expect(calls[2]!.stdin).toContain('CLAUDE-CHAT-FIRST');
      expect(calls[2]!.stdin).toContain('remember first hello');
      for (const call of calls) { expect(call.argv[call.argv.indexOf('--tools') + 1]).toBe(''); expect(call.argv).toContain('--strict-mcp-config'); }
      expect(h.f.rows('SELECT count(*) AS count FROM model_invocation_spend_reservations')).toEqual([{ count: 0 }]);
      const turns = h.f.rows('SELECT record FROM agent_turns').map(row => JSON.parse(row.record as string));
      expect(turns.map(turn => turn.outcome?.finish)).toEqual(expect.arrayContaining(['stop', 'cancelled', 'error']));
    }
  }, 120_000);
  it('K18: reads the alpha.62 profile shape, refuses unwitnessed rebinding and seals it only on a witnessed reconnect', async () => {
    const h = await harness(null);
    await h.connect('k18-first');
    const path = join(h.f.project, '.deckent/config.json'), original = JSON.parse(await readFile(path, 'utf8'));
    const profile = original.provider_invocation_profiles.profiles.find((p: Profile) => p.adapter.id === 'native-cli-headless');
    const bound = profile.adapter.definition.sourceBinding;
    const context = await loadConfiguredScopeContext(h.f.project, 'scope', { env: h.f.env }, 'read');
    expect(bound).toEqual({ schemaVersion: 1, installationId: context.installationId, companyId: context.config.company.id, scopeId: 'scope', principal: me[0] });
    delete profile.adapter.definition.sourceBinding;
    await writeFile(path, JSON.stringify(original)); platform.clearConfigCache();
    const legacy = parseModelInvocationProfile(profile), before = await readFile(path, 'utf8');
    await expect(resolveConfiguredModelUse(h.f.project, legacy, context.principal, { env: h.f.env })).rejects.toMatchObject({ code: 'NATIVE_AGENT_RECONNECT_REQUIRED' });
    expect(await readFile(path, 'utf8')).toBe(before);
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false);
    await expect(h.connect('k18-no-witness')).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(path, 'utf8')).toBe(before);
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    await expect(h.connect('k18-reconnect')).resolves.toMatchObject({ status: 'connected', steps: { profile: 'written' } });
    expect((await h.profile())!.adapter.definition.sourceBinding).toEqual(bound);
    const fresh = parseModelInvocationProfile(await h.profile());
    await expect(resolveConfiguredModelUse(h.f.project, fresh, context.principal, { env: h.f.env })).resolves.toBeNull();
    // K4: a model of this channel left at an older catalog revision (a sibling connect stopped before carrying it) is named only under the direct
    // activation read's own authorization: once the person may no longer use it (its model-use check refuses), the result does not name it.
    const left = fresh.reference, sibling = { model: { nativeId: seed.recommendedActivations[0]!.modelIds.find(id => id !== nativeId)! } };
    const carry = activationOwners.carryConfiguredModelActivation;
    const stop = vi.spyOn(activationOwners, 'carryConfiguredModelActivation').mockImplementation(async (root, input, ...rest) => {
      if (input.commandId.includes('.carry.') && input.reference.modelId === left.modelId) throw new ModelActivationStoreError('MODEL_ACTIVATION_OUTCOME_UNKNOWN');
      return carry(root, input, ...rest);
    });
    try { await expect(h.connect('k4-sibling', sibling)).rejects.toMatchObject({ code: 'MODEL_ACTIVATION_OUTCOME_UNKNOWN' }); } finally { stop.mockRestore(); }
    expect((await h.connect('k4-again', sibling)).staleActivations?.map(row => row.reference)).toEqual([left]);
    const policyPath = join(h.f.data, 'policy.json'), policy = await readFile(policyPath, 'utf8');
    const deny = { id: 'deny-left-use', effect: 'deny', actions: ['invoke'], scopes: 'all', principals: me, resource: { kind: 'model-invocation', ids: [modelInvocationTargetId(left)] } };
    await h.f.writePolicy([...h.f.grants, deny]);
    expect(await h.connect('k4-denied', sibling)).not.toHaveProperty('staleActivations');
    await writeFile(policyPath, policy); platform.clearConfigCache();
    // The same during the scan: once its snapshot is read, a removed permission, a refreshed catalog, a changed profile (the person's model use) or the
    // model's content changed under the same catalog revision names nothing rather than something wrong (each row is re-read directly just before it is added).
    const configPath = join(h.f.project, '.deckent/config.json'), config = await readFile(configPath, 'utf8'), open = inspection.openModelInspection;
    type Written = { provider_catalog: { providers: { id: string; models: { id: string; version: number; nativeId: string }[] }[] };
      provider_invocation_profiles: { profiles: { reference: unknown; adapter: { definition: Record<string, unknown> } }[] } };
    const edit = (change: (value: Written) => void) => async () => { const value = JSON.parse(config) as Written; change(value); await writeFile(configPath, JSON.stringify(value)); };
    const midScan = async (commandId: string, change: () => Promise<unknown>) => {
      const scan = vi.spyOn(inspection, 'openModelInspection').mockImplementation(async (...args) => { const snapshot = await open(...args); await snapshot.context(); await change(); return snapshot; });
      try { return await h.connect(commandId, sibling); } finally { scan.mockRestore(); await writeFile(policyPath, policy); await writeFile(configPath, config); platform.clearConfigCache(); }
    };
    expect.soft(await midScan('k4-scan-policy', () => h.f.writePolicy([...h.f.grants, deny]))).not.toHaveProperty('staleActivations');
    expect.soft(await midScan('k4-scan-catalog', async () => { const value = JSON.parse(config); value.provider_catalog.revision = 'k4-refreshed'; await writeFile(configPath, JSON.stringify(value)); }))
      .not.toHaveProperty('staleActivations');
    expect.soft(await midScan('k4-scan-profile', edit(value => { value.provider_invocation_profiles.profiles.find(row => JSON.stringify(row.reference) === JSON.stringify(left))!
      .adapter.definition['sourceBinding'] = { ...bound, principal: { ...me[0], subject: 'another-person' } }; }))).not.toHaveProperty('staleActivations');
    expect.soft(await midScan('k4-scan-content', edit(value => { value.provider_catalog.providers.find(row => row.id === left.providerId)!.models
      .find(row => row.id === left.modelId && row.version === left.modelVersion)!.nativeId = 'k4-changed-native'; }))).not.toHaveProperty('staleActivations');
    expect((await h.connect('k4-scan-control', sibling)).staleActivations?.map(row => row.reference)).toEqual([left]);
    // A witnessed reconnect cannot launder a source bound in another company/installation/scope/person.
    for (const changed of [{ ...bound, installationId: 'another-installation' }, { ...bound, companyId: 'another-company' },
      { ...bound, scopeId: 'another-scope' }, { ...bound, principal: { ...me[0], subject: 'another-person' } }]) {
      const copied = JSON.parse(await readFile(path, 'utf8'));
      copied.provider_invocation_profiles.profiles.find((p: Profile) => p.adapter.id === 'native-cli-headless').adapter.definition.sourceBinding = changed;
      await writeFile(path, JSON.stringify(copied)); platform.clearConfigCache();
      const unchanged = await readFile(path, 'utf8');
      const refused = await h.connect('k18-copied').then(() => null, (error: Error & { code?: string }) => error);
      expect(refused).toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' }); expect(refused!.message).not.toMatch(/<[a-z]+>/u);
      // Walk B2 (R2): a sign-in bound in another project's scope names that project and the step there; any other mismatch keeps the general text.
      if (changed.scopeId === 'another-scope') expect(refused!.message).toContain('This project uses the sign-in of project another-scope');
      else expect(refused!.message).toContain('does not match the installation, company, scope or person');
      expect(await readFile(path, 'utf8')).toBe(unchanged);
    }
  });
  it('N19: an MCP actor can neither connect the person\'s login nor change its consent', async () => {
    const h = await harness(true);
    const path = join(h.f.project, '.deckent/config.json'), before = await readFile(path, 'utf8');
    const ledgerBefore = await readFile(h.f.ledger);
    await expect(withMcpPrincipal(() => h.connect('c-0'))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    await expect(withMcpPrincipal(() => h.connect('c-1', { delegate: ['ai'] }))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    const server = createMcpServer({ connectModel: command => withMcpPrincipal(() => connectModel(h.f.project, command, { env: h.f.env })) } as McpApplications,
      { maxConcurrentCalls: 1, responseMaxBytes: 1_000_000 }, 'en');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); const client = new Client({ name: 'f11-fixture', version: '1' }); await client.connect(clientTransport);
    try {
      const result = await client.callTool({ name: 'connect_model', arguments: { schemaVersion: 1, commandId: 'mcp-delegate', scopeId: 'scope',
        connection: 'claude-cli-subscription', model: { nativeId }, cli: { executable: h.executable, configDir: h.configDir }, delegate: ['ai', 'system'] } });
      expect(result.isError).toBe(true); expect(JSON.stringify(result)).toContain('AUTHORITY_WITNESS_REQUIRED');
    } finally { await client.close(); await server.close(); }
    expect(await readFile(h.f.ledger)).toEqual(ledgerBefore);
    expect(await readFile(path, 'utf8')).toBe(before); expect(await h.spawns()).toEqual([]);
  });
  it('the person connects: preflight without a model call, uid floor and login dir sealed, subscription profile with no key; consent is theirs to give, keep and withdraw', async () => {
    const h = await harness(true), { person, cli, argv } = await unwitnessedDelegation(h), path = join(h.f.project, '.deckent/config.json');
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    const first = await h.connect('c-1');
    // Owner 2026-11-08: a first connect without a choice lets the person's AI actor use the login (`system` stays opt-in).
    expect(first).toMatchObject({ status: 'connected', credentialRef: null, tariff: 'unmetered', cli: { configDir: h.configDir, delegate: ['ai'] },
      steps: { catalog: 'written', declaration: 'written', profile: 'written', activation: 'written' } });
    expect(await h.spawns()).toEqual(expect.arrayContaining(['version', 'help', 'auth']));
    expect(await h.spawns()).not.toContain('call');
    const profile = (await h.profile())!;
    expect(profile).toMatchObject({ schemaVersion: 2, billingAxis: 'subscription', allocation: { maxCalls: null, maxInFlight: 1 }, adapter: { id: 'native-cli-headless', definition: { schemaVersion: 1, executable: h.executable,
      configDir: h.configDir, ownerUid: process.getuid!(), delegatedUse: { consentedBy: me[0], classes: ['ai'] } } } });
    expect(String(profile.adapter.definition['stateDir'])).toContain(join('headless', ''));
    const granted = await person({}, 'c-2');
    console.info('F11 synthetic-person PTY:', JSON.stringify(granted));
    expect(granted.status).toBe(0); expect(granted.output).toContain('"delegate":["ai","system"]');
    const consent = (await h.profile())!.adapter.definition['delegatedUse'];
    expect(consent).toEqual({ consentedBy: me[0], atMs: expect.any(Number), classes: ['ai', 'system'] });
    // A reconnect without a consent choice keeps it byte for byte; the same choice again changes nothing.
    expect(await h.connect('c-3')).toMatchObject({ steps: { profile: 'present' }, cli: { delegate: ['ai', 'system'] } });
    expect(await h.connect('c-4', { delegate: ['ai', 'system'] })).toMatchObject({ steps: { profile: 'present' } });
    expect((await h.profile())!.adapter.definition['delegatedUse']).toEqual(consent);
    const globalPath = platform.resolveGlobalConfigPaths(h.f.env).platformPath;
    const durable = async () => ({ project: await readFile(path), global: await readFile(globalPath), ledger: await readFile(h.f.ledger), spawns: await h.spawns() });
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false);
    const exact = await durable();
    expect(await h.connect('c-read', { delegate: ['ai', 'system'] })).toMatchObject({ status: 'connected', reference: first.reference,
      cli: first.cli && { ...first.cli, delegate: ['ai', 'system'] }, steps: { catalog: 'present', declaration: 'present', profile: 'present', activation: 'present', carried: 0 } });
    expect(await durable()).toEqual(exact);
    const db = new DatabaseSync(h.f.ledger);
    try { db.prepare('DELETE FROM model_activations WHERE scope_id=? AND provider_id=? AND provider_version=? AND model_id=? AND model_version=?')
      .run('scope', first.reference.providerId, first.reference.providerVersion, first.reference.modelId, first.reference.modelVersion); }
    finally { db.close(); }
    const incomplete = await durable();
    expect(incomplete.ledger).not.toEqual(exact.ledger);
    await expect(h.connect('c-read', { delegate: ['ai', 'system'] })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await durable()).toEqual(incomplete);
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    await h.connect('c-repair');
    expect(await h.connect('c-shrink', { delegate: ['ai'] })).toMatchObject({ cli: { delegate: ['ai'] } });
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false);
    const beforeExpand = await readFile(path, 'utf8');
    await expect(h.connect('c-expand', { delegate: ['ai', 'system'] })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(path, 'utf8')).toBe(beforeExpand);
    const revocation = argv.map(value => value === 'ai,system' ? 'none' : value === 'f11-cli' ? 'c-5' : value);
    const revoked = await promisify(execFile)(process.execPath, [cli, ...revocation],
      { cwd: h.f.project, env: { ...h.f.env, CLAUDECODE: '1', AI_AGENT: 'fixture-agent' } });
    expect(JSON.parse(revoked.stdout)).toMatchObject({ steps: { profile: 'written' }, cli: { delegate: [] } });
    await expect(withMcpPrincipal(() => h.connect('c-mcp-withdraw', { delegate: [] }))).rejects.toMatchObject({ code: 'HEADLESS_PERSON_REQUIRED' });
    expect((await h.profile())!.adapter.definition['delegatedUse']).toBeNull();
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    // R5: real config publication followed by a rejected prune/read/binding, through the production provider port.
    for (const wanted of [['ai'], []] as const) for (const fault of ['before', 'prune', 'layers', 'binding'] as const) {
      const before = wanted.length ? [] : ['ai'];
      await h.connect(`reset-${wanted.length}-${fault}`, { delegate: before });
      const path = join(h.f.project, '.deckent/config.json'), bytesBefore = await readFile(path, 'utf8');
      let attempts = 0, caught: unknown;
      const readLayers = configComposition.snapshotConfiguredConfig, readBinding = catalog.inspectModelBinding;
      let published = false;
      // The pinned writer prunes under its own lock. Fail the real deletion after replacement.
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      const prune = vi.mocked(unlink).mockImplementation(async file => {
        if (String(file).includes('/config.json.bak.') && await realpath(dirname(String(file))) === dirname(path)) {
          published = (await readFile(path, 'utf8')) !== bytesBefore;
          if (published && fault === 'prune') throw new Error('fixture prune rejection after publication');
        }
        await actual.unlink(file);
      });
      const layers = vi.spyOn(configComposition, 'snapshotConfiguredConfig').mockImplementation(async (...args) => {
        if (fault === 'layers' && published) throw platform.ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
        return readLayers(...args);
      });
      const binding = vi.spyOn(catalog, 'inspectModelBinding').mockImplementation(async (...args) => {
        if (fault === 'binding' && published) throw platform.ErrorRegistry.createError('POLICY_DENIED');
        return readBinding(...args);
      });
      try {
        const port = providerPanelPort(h.f.project, 'scope', { providerConnect: {
          kinds: [{ id: 'claude-cli-subscription', labelKey: 'tui.provider.kind.claudeCli', available: true, endpointDefault: null, endpointEditable: false,
            keyRequired: false, secretName: null, probePath: null, endpointChoices: [], headlessLogin: true }], endpoint: () => ({ ok: false, reason: 'unused' }),
          probe: async () => { throw new Error('unused'); }, loginDir: async () => ({ owned: h.configDir }), login: async () => null },
          connectModel: async (_root, command) => {
            attempts++;
            try { return await h.connect(command.commandId, { delegate: command.delegate, ...(fault === 'before' ? { model: { nativeId: 'missing-fixture-model' } } : {}) }); }
            catch (error) { caught = error; throw error; }
          } }, { env: h.f.env }, 'en', error => String((error as { code: string }).code)).subscription!;
        const outcome = await port.connect('claude-cli-subscription', null, wanted);
        const code = fault === 'before' ? 'MODEL_CONNECT_MODEL_UNKNOWN' : fault === 'prune' ? 'CONFIG_BACKUP_PRUNE_FAILED' : fault === 'layers' ? 'CONFIG_READ_IO_HOLD' : 'POLICY_DENIED';
        expect(caught).toMatchObject({ code, params: { connectPhase: fault === 'before' ? 'before-profile-write' : fault === 'prune' ? 'profile-write-started' : 'profile-written' } });
        expect(outcome).toMatchObject({ connected: false, delegate: null, state: fault === 'before' ? 'not-applied' : fault === 'prune' ? 'unknown' : 'applied-unverified' });
        expect(outcome.lines.map(line => line.text).join('\n')).toContain(code); expect(attempts).toBe(1);
        if (fault === 'prune') expect(outcome.summary).toContain('/provider');
        if (fault === 'before') expect(await readFile(path, 'utf8')).toBe(bytesBefore);
        else expect(await readFile(path, 'utf8')).not.toBe(bytesBefore);
        const consent = (await h.profile())!.adapter.definition['delegatedUse'] as { classes: string[] } | null;
        expect(consent?.classes ?? []).toEqual(fault === 'before' ? before : wanted);
      } finally { prune.mockReset(); layers.mockRestore(); binding.mockRestore(); }
    }
  }, 120_000);
  it('L098: a consent change held for approval finishes when the same command runs again after the allow, with the time it was asked', async () => {
    const h = await harness(null), decide = async (approvalId: string) => terminalApproval(h.f.project, 'decide', { schemaVersion: 1, scopeId: 'scope', approvalId, commandId: `decide-${approvalId}`, expectedRevision: 0,
      decision: 'allow', reason: 'Allowed in the terminal', channel: 'local-terminal-card' }, { env: h.f.env });
    await h.connect('l098-first');
    await h.f.writePolicy([...h.f.grants, { id: 'ask-profiles', effect: 'require-approval', actions: ['write'], scopes: 'all', principals: me, resource: { kind: 'config', ids: ['project:provider_invocation_profiles'] } },
      { id: 'decide', effect: 'allow', actions: ['inspect', 'decide'], scopes: 'all', principals: me, resource: { kind: 'approval', ids: 'all' } }]); platform.clearConfigCache();
    const change = () => h.connect('l098-consent', { delegate: ['ai', 'system'] }), before = Date.now(), pending = await change(), asked = Date.now();
    expect(pending).toMatchObject({ status: 'approval-pending', approval: { keyPath: 'provider_invocation_profiles' } });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await change()).approval).toEqual(pending.approval);
    expect((await h.profile())!.adapter.definition['delegatedUse']).toMatchObject({ classes: ['ai'] });
    await decide(pending.approval!.approvalId);
    expect(await change()).toMatchObject({ status: 'connected', steps: { profile: 'written' } });
    const consent = (await h.profile())!.adapter.definition['delegatedUse'] as { atMs: number };
    expect(consent).toMatchObject({ consentedBy: me[0], classes: ['ai', 'system'] });
    expect(consent.atMs).toBeGreaterThanOrEqual(before); expect(consent.atMs).toBeLessThanOrEqual(asked);
    // Another command asks for itself: an earlier allow never carries a new consent change.
    const other = await h.connect('l098-other', { delegate: ['ai'] });
    expect(other).toMatchObject({ status: 'approval-pending' }); expect(other.approval!.approvalId).not.toBe(pending.approval!.approvalId);
  }, 60_000);
  it('without flags: the first CLI of the registry name in PATH (S7: that path, not its realpath) and s3c the Brain\'s own login dir (never ~/.claude); none in PATH is refused typed', async () => {
    const h = await harness(true), bin = join(h.f.data, 'path-bin'), home = h.f.env.HOME;
    await mkdir(bin); await symlink(h.executable, join(bin, 'claude')); await mkdir(join(home, '.claude'), { mode: 0o700 });
    const run = (env: Record<string, string>, commandId: string) => connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId, scopeId: 'scope',
      connection: 'claude-cli-subscription', endpoint: null, model: { nativeId } }, { env: { ...h.f.env, ...env } });
    await expect(run({ PATH: join(h.f.data, 'empty-bin') }, 'c-0')).rejects.toMatchObject({
      code: 'HEADLESS_CLI_UNAVAILABLE', params: { check: 'path-search-empty' },
    });
    // `/provider` names the missing program before any choice, with the same lookup and nothing started.
    const program = (PATH: string) => modelConnect.headlessLoginProgram('claude-cli-subscription', { env: { ...h.f.env, PATH } });
    expect(await program(join(h.f.data, 'empty-bin'))).toMatchObject({ name: 'claude', problem: { code: 'HEADLESS_CLI_UNAVAILABLE', params: { check: 'path-search-empty' } } });
    expect(await program(bin)).toEqual({ name: 'claude', problem: null });
    expect(await h.spawns()).toEqual([]);
    const owned = join(await realpath(home), '.deckent', 'headless', 'logins', 'claude');
    await expect(run({ PATH: bin }, 'c-1')).resolves.toMatchObject({ status: 'connected', cli: { configDir: owned, owned: true } });
    expect((await h.profile())!.adapter.definition).toMatchObject({ executable: join(bin, 'claude'), configDir: owned });
    expect((await lstat(owned)).mode & 0o777).toBe(0o700);
    // An explicit dir is the person's override, never the default; the doctor tells the two apart (no spawn, nothing created).
    expect(await h.connect('c-2')).toMatchObject({ cli: { configDir: h.configDir, owned: false, governedUse: 'outside-installation' } });
    const section = () => readFile(join(h.f.project, '.deckent/config.json'), 'utf8').then(text => (JSON.parse(text) as Record<string, unknown>)['provider_invocation_profiles']);
    expect((await readConfiguredHeadlessLogins(await section(), 'scope', { env: h.f.env })).map(login => [login.configDir, login.owned])).toEqual([[h.configDir, false]]);
    const custody = async () => {
      const profile = parseModelInvocationProfile(await h.profile());
      const query = nativeReadinessQuery(profile, 'worker')!;
      const gate = configuredNativeChatReadiness(h.f.project, { env: h.f.env }, false, [profile]);
      return Promise.all([inspectSubscriptionReadiness(query, gate), readConfiguredHeadlessLogins(await section(), 'scope', { env: h.f.env })]);
    };
    const [worker, displayed] = await custody();
    expect(worker).toMatchObject({ governedUse: 'outside-installation' });
    expect(displayed).toMatchObject([{ governedUse: 'outside-installation' }]);
    const options = { env: h.f.env }, inspectCatalog = () => inspectConfiguredModelCatalog(h.f.project, { schemaVersion: 1, scopeId: 'scope' }, options);
    const catalogView = await inspectCatalog();
    const connection = catalogView.channels.find(channel => channel.channelId === 'claude-cli-subscription');
    expect(connection).toMatchObject({ access: 'allowed', models: expect.arrayContaining([expect.objectContaining({ governedUse: 'outside-installation' })]) });
    for (const locale of ['en', 'tr'] as const) {
      const reason = locale === 'en' ? 'Governed chat and workers are not ready' : 'yönetilen sohbet ve işçiler hazır değil';
      const next = 'deckent models login --connection claude-cli-subscription';
      const readinessText = subscriptionReadinessText(worker, locale, 'claude-cli-subscription');
      expect(readinessText).toContain(reason); expect(readinessText).toContain(next);
      let text = '';
      const stdout = new Writable({ write(chunk, _encoding, done) { text += String(chunk); done(); } });
      expect(await main(['models', 'catalog', 'list', '--scope', 'scope', '--lang', locale],
        { root: h.f.project, env: h.f.env, stdout, inspectModelCatalog: inspectCatalog })).toBe(0);
      expect(text).toContain(reason); expect(text).toContain(next);
      const server = createMcpServer({ inspectModelCatalog: inspectCatalog } as McpApplications, { maxConcurrentCalls: 1, responseMaxBytes: 1_000_000 }, locale);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      const client = new Client({ name: 'readiness-fixture', version: '1' });
      await client.connect(clientTransport);
      try {
        const read = await client.callTool({ name: 'inspect_model_catalog', arguments: { schemaVersion: 1, scopeId: 'scope' } });
        expect(read.isError ?? false).toBe(false);
        expect(JSON.stringify(read)).toContain(reason); expect(JSON.stringify(read)).toContain(next);
      } finally { await client.close(); await server.close(); }
    }
    await run({ PATH: bin }, 'c-3');
    expect((await readConfiguredHeadlessLogins(await section(), 'scope', { env: h.f.env })).map(login => [login.configDir, login.owned])).toEqual([[owned, true]]);
    const [insideWorker, [insideLogin]] = await custody();
    expect(insideWorker ?? {}).not.toHaveProperty('governedUse');
    expect(insideLogin).not.toHaveProperty('governedUse');
    // /provider: a closed preflight's re-read sandbox refusal explains the row; the readiness state is the same object without it, and an
    // altered or missing record, or any other unregistered diagnostic, keeps today's reading.
    const profile = parseModelInvocationProfile(await h.profile()), preflight = join(String(profile.adapter.definition['stateDir']), 'preflight.json');
    const original = await readFile(preflight, 'utf8');
    const panel = subscriptionReadinessPort(h.f.project, 'scope', { inspectSubscriptionReadiness: inspectConfiguredNativeChat }, { env: h.f.env });
    const sandbox = producedSandboxRefusal('en');
    const shown = async (check: unknown) => {
      await writeFile(preflight, JSON.stringify({ schemaVersion: 1, state: 'closed', refusal: 'SANDBOX_VIEW_TOO_LARGE', check }));
      return panel.inspect('chat', profile.reference);
    };
    // The earlier example's sum and text hold, but no isolated view yields its "other setup 4": the panel keeps its previous explanation.
    // A producer-made refusal with a hidden launcher package path is shown too; one "other setup" argument more than the producer's cannot be built.
    expect(await shown(producedSandboxRefusal('en', 1_500, true))).toMatchObject({ diagnostic: { code: 'SANDBOX_VIEW_TOO_LARGE' } });
    const made = platform.readHeadlessDiagnosticRecord('SANDBOX_VIEW_TOO_LARGE', sandbox).params as Record<string, number>;
    const oneMore = argumentCountRefusal(made['count']! + 1, { home: 0, protective: made['protective']!, pins: 0, remounts: 2, tail: made['tail']! }, { DECKENT_LANGUAGE: 'en' }, true);
    const [refused, altered, missing, unbuildable] = [await shown(sandbox), await shown(UNPRODUCIBLE_SANDBOX_REFUSAL), await shown(null), await shown(oneMore)];
    // The record is read with the observation reader's checks: a readable-by-others file or a link to the same record shows nothing.
    expect(await shown(sandbox)).toMatchObject({ diagnostic: { code: 'SANDBOX_VIEW_TOO_LARGE' } });
    await chmod(preflight, 0o644); const shared = await panel.inspect('chat', profile.reference); await chmod(preflight, 0o600);
    await rename(preflight, `${preflight}.target`); await symlink(`${preflight}.target`, preflight);
    const linked = await panel.inspect('chat', profile.reference);
    await rm(preflight); await rm(`${preflight}.target`);
    const deleted = await panel.inspect('chat', profile.reference);
    await writeFile(preflight, original, { mode: 0o600 });
    const plain = await panel.inspect('chat', profile.reference);
    expect(refused).toMatchObject({ diagnostic: { code: 'SANDBOX_VIEW_TOO_LARGE' } });
    expect(plain).not.toHaveProperty('diagnostic');
    // Every field except the one explanatory diagnostic is the plain reading's, and the plain reading has no other field.
    expect(Object.fromEntries(Object.entries(refused).filter(([key]) => key !== 'diagnostic'))).toStrictEqual(plain);
    for (const other of [altered, missing, unbuildable, shared, linked, deleted]) expect(other).toStrictEqual(plain);
    expect(subscriptionReadinessText(refused, 'en', 'claude-cli-subscription')).toContain(sandbox);
    expect(subscriptionReadinessText(refused, 'tr', 'claude-cli-subscription')).toContain(producedSandboxRefusal('tr'));
    expect(localNativeAgentReadinessSchema.safeParse({ state: 'unknown', reason: 'NATIVE_AGENT_CLI_UNAVAILABLE',
      diagnostic: platform.ErrorRegistry.createError('SANDBOX_VIEW_TOO_LARGE', { message: sandbox, params: { check: sandbox } }) }).success).toBe(false);
  });
  it('s3c models login: an MCP actor or a caller without the terminal witness is refused before anything is created or started; the person signs the own dir in', async () => {
    const h = await harness(null), owned = join(await realpath(h.f.env.HOME), '.deckent', 'headless', 'logins');
    const exe = await writeFakeCli(join(h.f.data, 'bin'), { logPath: join(h.configDir, '.claude.json'), authFromLogin: true });
    const login = (confirm: () => Promise<boolean>, attest = true, over: Record<string, unknown> = {}) => loginConfiguredHeadless({ connection: 'claude-cli-subscription',
      executable: exe, ...over }, { env: h.f.env }, confirm, { attest: async () => attest });
    const asked: unknown[] = [], yes = async (dir?: unknown) => { asked.push(dir); return true; };
    await expect(withMcpPrincipal(() => login(yes))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    await expect(login(yes, false)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(asked).toEqual([]); expect(existsSync(owned)).toBe(false); expect(await h.spawns()).toEqual([]);
    await expect(login(yes, true, { connection: 'anthropic-api' })).rejects.toMatchObject({ code: 'MODEL_CONNECT_NOT_CONNECTABLE' });
    // The card answered no: the dir exists (0700, empty), nothing ran.
    expect(await login(async () => false)).toBeNull();
    expect(await readdir(join(owned, 'claude'))).toEqual([]); expect(await h.spawns()).toEqual([]);
    const done = await login(yes);
    expect(done).toMatchObject({ configDir: join(owned, 'claude'), owned: true, exit: 'completed', signedIn: true, authMethod: 'claude.ai' });
    expect(asked).toEqual([{ configDir: join(owned, 'claude'), owned: true }]);
    expect(await h.spawns()).toEqual(['login']);
    // The person's override signs a dir they name in instead (an AI actor never reaches this: refused above for every input).
    expect(await login(yes, true, { configDir: h.configDir })).toMatchObject({ configDir: h.configDir, owned: false });
    // K3: the existing person witness and declined-card path also fence an explicit Codex login method.
    const codexDir = join(h.f.data, 'codex-login'); await mkdir(codexDir, { mode: 0o700 });
    const codexExe = await writeFakeCodexCli(join(h.f.data, 'bin'), { logPath: join(codexDir, 'config.toml'), authFromLogin: true });
    const codexLogin = (loginMethod: string, confirm = yes) => loginConfiguredHeadless({ connection: loginMethod === 'browser' ? 'codex' : 'codex-cli-subscription', configDir: codexDir,
      executable: codexExe, loginMethod }, { env: h.f.env }, confirm, { attest: async () => true });
    await expect(withMcpPrincipal(() => codexLogin('device-auth'))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await codexLogin('device-auth', async () => false)).toBeNull();
    expect(await readdir(codexDir)).toEqual([]);
    for (const method of ['browser', 'device-auth']) expect(await codexLogin(method)).toMatchObject({ exit: 'completed', signedIn: true, authMethod: 'chatgpt' });
    const logged = (await readFile(join(codexDir, 'config.toml'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { mode: string; argv: string[] });
    expect(logged.filter(row => row.mode === 'login').map(row => row.argv)).toEqual([
      ['-c', 'cli_auth_credentials_store="file"', 'login'], ['-c', 'cli_auth_credentials_store="file"', 'login', '--device-auth']]);
    expect((await lstat(join(codexDir, 'auth.json'))).mode & 0o777).toBe(0);
  });
  it('N9: a CLI that is not logged in is refused typed and nothing is written; Codex: the headless profile connects without a worker image, the image gates only the worker activation', async () => {
    const h = await harness(true, { loggedIn: false });
    await expect(h.connect('c-1')).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_REQUIRED' });
    expect(await h.profile()).toBeUndefined();
    const pull = { model: { pull: 'available' } };
    await expect(h.connect('bad-login', pull)).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_REQUIRED' });
    const switchVersion = async (version: string) => writeFakeCli(dirname(h.executable), { version, logPath: join(h.configDir, '.claude.json') });
    await switchVersion('unreadable');
    await expect(h.connect('unreadable', pull)).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { reason: 'unreadable' } });
    await switchVersion('2.1.100');
    const none = await h.connect('none', pull).catch((error: platform.DeckentError) => error);
    expect(none).toMatchObject({ code: 'MODEL_CONNECT_NO_AVAILABLE', params: { connectPhase: 'before-profile-write' } });
    for (const locale of ['en', 'tr'] as const) {
      const message = (none as platform.DeckentError).localize!(locale).message;
      expect(message.split('\n').filter(line => line.includes('2.1.100'))).toHaveLength(7);
      expect(message.match(/Update the CLI|CLI’ı güncelleyip/gu)).toHaveLength(1);
      expect(message).toContain('2.1.100'); expect(message).toContain('2.1.354'); expect(message).not.toMatch(/price|fiyat/iu);
    }
    expect(await h.profile()).toBeUndefined();
    await switchVersion('2.1.353');
    await expect(h.connect('single')).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { reason: 'too-old' } });
    const older = await h.connect('compatible', pull);
    const skipped = ['claude-opus-5-6', 'claude-sonnet-5-6'];
    expect(older.models?.filter(row => row.state === 'cliTooOld')).toMatchObject(skipped.map(nativeId =>
      ({ nativeId, version: '2.1.353', minimum: '2.1.354', remainingDelegate: [] })));
    expect(older.models).toContainEqual(expect.objectContaining({ state: 'connected', nativeId: 'claude-opus-5-5' }));
    await switchVersion('2.1.354');
    const granted = await h.connect('all', { ...pull, delegate: ['ai'] });
    expect(granted.models?.every(row => row.state === 'connected')).toBe(true);
    await switchVersion('2.1.353');
    const revoked = await h.connect('withdraw', { ...pull, delegate: [] });
    expect(revoked.models?.filter(row => row.state === 'cliTooOld')).toMatchObject(skipped.map(nativeId => ({ nativeId, remainingDelegate: ['ai'] })));
    const consent = async () => {
      const saved = JSON.parse(await readFile(join(h.f.project, '.deckent/config.json'), 'utf8'));
      return saved.provider_invocation_profiles.profiles.filter((row: Profile) => row.adapter.id === 'native-cli-headless' && row.adapter.definition['delegatedUse'])
        .map((row: Profile & { reference: { modelId: string } }) => row.reference.modelId).sort();
    };
    expect(await consent()).toEqual(['opus-5-6', 'sonnet-5-6']);
    await switchVersion('2.1.354');
    const restored = await h.connect('preserve', pull);
    expect(restored.cli?.delegate).toEqual(['ai']);
    expect(restored.models).toContainEqual(expect.objectContaining({ nativeId: 'claude-opus-5-5', delegate: [] }));
    expect(restored.models).toContainEqual(expect.objectContaining({ nativeId: 'claude-opus-5-6', delegate: ['ai'] }));
    expect(await consent()).toEqual(['opus-5-6', 'sonnet-5-6']);
    await h.connect('withdraw-all', { ...pull, delegate: [] });
    expect(await consent()).toEqual([]);
    expect(await h.spawns()).not.toContain('call');
    // Codex (owner 2026-10-31, gate narrowed): without a worker image the connect writes the declaration, the headless profile (catalog family, the
    // consent given) and the chat activation, activates no worker model and says so; with an admitted image it also activates the worker model.
    // Preflight only: no model call.
    const codexDir = join(h.f.data, 'codex-login'), codexModel = codexSeed.recommendedActivations[0]!.modelIds[0]!, path = join(h.f.project, '.deckent/config.json');
    await mkdir(codexDir, { mode: 0o700 });
    const codexExe = await writeFakeCodexCli(join(h.f.data, 'bin'), { logPath: join(codexDir, 'config.toml') });
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const codex = (commandId: string) => connectConfiguredModel(h.f.project, { schemaVersion: 1, commandId, scopeId: 'scope', connection: 'codex-cli-subscription', endpoint: null,
      model: { nativeId: codexModel }, cli: { executable: codexExe, configDir: codexDir }, delegate: ['ai'] }, { env: h.f.env });
    const workerModel = async () => (await inspectConfiguredModelCatalog(h.f.project, { schemaVersion: 1, scopeId: 'scope', channelId: 'codex-cli-subscription' }, { env: h.f.env }))
      .channels.find(channel => channel.channelId === 'codex-cli-subscription')?.models.find(entry => entry.model.nativeId === codexModel)?.activation?.state ?? null;
    await expect(codex('x-0')).resolves.toMatchObject({ status: 'connected', cli: { configDir: codexDir, delegate: ['ai'] }, worker: 'image-required',
      steps: { declaration: 'written', profile: 'written', activation: 'written' } });
    expect(await workerModel()).not.toBe('active');
    expect((await inspectConfiguredInvocableModels(h.f.project, 'scope', { env: h.f.env })).models.find(model => model.nativeId === codexModel)?.availability).toEqual({ invocable: true, reason: null });
    const written = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    const profiles = (written['provider_invocation_profiles'] as { profiles: (Profile & { protocol: { family: string } })[] }).profiles;
    expect(profiles.find(item => item.protocol.family === CODEX_FAMILY)).toMatchObject({ schemaVersion: 2, billingAxis: 'subscription', adapter: { id: 'native-cli-headless',
      definition: { executable: codexExe, configDir: codexDir, delegatedUse: { classes: ['ai'] } } } });
    expect(roleModelInvocationReference({ modelRoles: undefined, providerCatalog: written['provider_catalog'], activation: async () => null }, written['provider_invocation_profiles'], 'scope',
      { channelId: 'codex-cli-subscription', modelId: codexModel })).toMatchObject({ providerId: 'codex-cli-subscription' });
    await writeFile(path, JSON.stringify({ ...written, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: { profiles: [{ id: 'codex-worker', version: 1,
      parameters: { nativeSubscription: { provider: 'codex', preflight: { cliVersion: 'codex-cli 9.1.0' } } } }] } } }));
    await expect(codex('x-1')).resolves.toMatchObject({ status: 'connected', worker: 'written', steps: { declaration: 'present', profile: 'present', activation: 'written' } });
    expect(await workerModel()).toBe('active');
  }, 120_000);
});
