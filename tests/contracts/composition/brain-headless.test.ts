// S3-4: the Brain plans through the subscription CLI step, resolved like any model (catalog, profile, activation, S2 role gate, invocation
// application), with a scripted fake CLI: no real CLI and no model call. The fake replays the HEADLESS-0 line shapes for the fixture model id.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planRun } from '../../../src/index.js';
import { createHash } from 'node:crypto';
import { encodeModelBindingDefinition } from '#domain/index.js';
import { readLocalOsIdentity, openSqliteModelActivationStore } from '#adapters/index.js';
import { ModelActivationApplication, ModelBindingApplication, modelInvocationTargetId } from '#engine/index.js';
import { CODEX_FAMILY, codexAnswer, writeFakeCodexCli } from '../../fixtures/native-headless/codex.js';
import { clearConfigCache, type DeckentError } from '#platform/index.js';
import { proposalFixture } from '../support/run-proposal.js';
import { brainProviderFixture } from '../support/brain-provider.js';
import { assistantLine, initLine, noticeLine, rateLimitLine, resultLine, uiLine, writeFakeCli, type FakeStep } from '../../fixtures/native-headless/stream.js';
import { measureTestShellHost } from '../../fixtures/shell-host.js';
// S3-5: every headless CLI spawn runs in the bubblewrap realm; a host without one is covered by the real-sandbox guard, not silently here.
const sandbox = (await measureTestShellHost()).bubblewrap.status === 'available';

const MODEL = 'vendor/model', cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });
const command = { schemaVersion: 1 as const, scopeId: 's', commandId: 'plan-headless', intent: 'Plan a durable customer purchase' };
const { graph, budgetCeiling, requiredPermissions } = proposalFixture('business'), draft = JSON.stringify({ graph, budgetCeiling, requiredPermissions });
const lines = (text: string, result: Record<string, unknown> = {}, init: Record<string, unknown> = {}, rate = rateLimitLine()): FakeStep[] =>
  [uiLine(), initLine({ model: MODEL, ...init }), assistantLine(text, MODEL), rate, resultLine(text, result, MODEL)].map(line => ({ line }));
type Logged = { mode: string; argv: string[] };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(steps: FakeStep[]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deckent-brain-headless-'))); roots.push(root);
  const bin = join(root, 'bin'), configDir = join(root, 'login'), logPath = join(configDir, '.claude.json'); // S3-5: the isolated CLI's own state file
  await mkdir(bin); await mkdir(configDir, { mode: 0o700 });
  const executable = await writeFakeCli(bin, { logPath, steps, initCwd: 'actual' });
  const f = await brainProviderFixture({ noCharge: true, headless: { executable, configDir, stateDir: join(root, 'state') } }); cleanups.push(f.close);
  const log = async () => existsSync(logPath) ? (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Logged) : [];
  return { f, calls: async () => (await log()).filter(entry => entry.mode === 'call') };
}

describe.skipIf(process.platform !== 'linux' || !sandbox)('S3-4 Brain through the headless subscription step (fake CLI)', () => {
  it('plans one guarded turn: subscription contribution, no money, no prompt in argv, no effort flag (reasoning model-default and off)', async () => {
    const h = await fixture(lines(draft));
    const result = await planRun(h.f.project, command, h.f.options);
    const source = result.proposal.proposal.source;
    expect(source).toMatchObject({ kind: 'model', contribution: { billingAxis: 'subscription' } });
    const [call] = await h.calls();
    expect(call!.argv).toEqual(expect.arrayContaining(['--model', MODEL, '--max-turns', '1']));
    expect(call!.argv).not.toContain('--effort');
    expect(JSON.stringify(call!.argv)).not.toContain('durable customer purchase');
    // Brain `reasoning: off` on a CLI binding: the CLI has no thinking switch, so the request simply carries no effort (never a refusal).
    await writeFile(join(h.f.project, '.deckent/config.json'), JSON.stringify({ ...h.f.config, brain_planner: { reasoning: 'off' } })); clearConfigCache();
    await expect(planRun(h.f.project, { ...command, commandId: 'plan-off' }, h.f.options)).resolves.toMatchObject({ proposal: { proposal: { source: { kind: 'model' } } } });
    expect((await h.calls()).at(-1)!.argv).not.toContain('--effort');
  });
  it('N15: JSON cut at the output limit is truncated, not invalid', async () => {
    const h = await fixture(lines(draft.slice(0, 40), { stop_reason: 'max_tokens' }));
    await expect(planRun(h.f.project, command, h.f.options)).rejects.toMatchObject({ code: 'BRAIN_OUTPUT_TRUNCATED' });
  });
  it.each([
    ['N13 a rejected rate limit', lines('', { is_error: true, subtype: 'error_during_execution', api_error_status: 429 }, {}, rateLimitLine('rejected')), 'HEADLESS_QUOTA_EXHAUSTED', { resetsAtMs: 1792773600000 }],
    ['N13 credits required', lines('', {}, {}, rateLimitLine('rejected', { errorCode: 'credits_required' })), 'HEADLESS_CREDITS_REQUIRED', undefined],
    ['a login failure inside the run', lines('', { is_error: true, subtype: 'error_during_execution', api_error_status: 401 }), 'HEADLESS_LOGIN_REQUIRED', undefined],
    ['N2 an API key source', lines(draft, {}, { apiKeySource: 'ANTHROPIC_API_KEY' }), 'HEADLESS_GUARD_FAILED', { field: 'apiKeySource' }],
    ['N4 another model in the result', [uiLine(), initLine({ model: MODEL }), resultLine(draft, {}, 'other-model')].map(line => ({ line })), 'HEADLESS_GUARD_FAILED', { field: 'modelUsage' }],
    ['N14 the turn limit', lines('', { is_error: true, subtype: 'error_max_turns' }), 'BRAIN_OUTPUT_INVALID', { stage: 'error_max_turns' }],
    ['f5 a realm bound (CPU time)', [{ line: uiLine() }, { line: initLine({ model: MODEL }) }, { bound: { lower: ['--cpu=1:2'], burn: 'cpu' } }], 'HEADLESS_LIMIT_REACHED', { limit: 'cpu-time' }],
  ] as const)('names %s typed, sends once and never retries', async (_label, steps, code, params) => {
    const h = await fixture([...steps]);
    for (let attempt = 0; attempt < 2; attempt++) await expect(planRun(h.f.project, command, h.f.options)).rejects.toMatchObject({ code, ...(params ? { params } : {}) });
    expect(await h.calls()).toHaveLength(1);
  });
  it('tells the person of a signed-out CLI how to sign in, in both languages', async () => {
    const h = await fixture([uiLine(), initLine({ model: MODEL }), noticeLine('Not logged in', 'authentication_failed')].map(line => ({ line })));
    const error = await planRun(h.f.project, command, h.f.options).then(() => null, (failure: DeckentError) => failure);
    expect(error).toMatchObject({ code: 'HEADLESS_LOGIN_REQUIRED' });
    expect(String((error as Error).message)).toContain('deckent models login --connection'); expect(String((error as Error).message)).not.toContain('Nothing was sent'); // the call already ran
    for (const locale of ['en', 'tr'] as const) expect(error!.localize!(locale).message).toContain('`deckent models login --connection');
  });
});


describe.skipIf(process.platform !== 'linux' || !sandbox)('K8 Brain on the second subscription text profile', () => {
  it('plans through Codex with the existing role, activation and subscription path, no MCP/agent profile or HTTP fallback', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'deckent-brain-codex-'))); roots.push(root);
    const bin = join(root, 'bin'), configDir = join(root, 'login'), logPath = join(configDir, 'config.toml');
    await mkdir(bin); await mkdir(configDir, { mode: 0o700 });
    const executable = await writeFakeCodexCli(bin, { logPath, steps: codexAnswer(draft).map(line => ({ line })) });
    const f = await brainProviderFixture({ noCharge: true, headless: { executable, configDir, stateDir: join(root, 'state') } }); cleanups.push(f.close);
    // Reuse the real fixture's stores and policy; install a separate model revision with the second registry protocol.
    const reference = { ...f.reference, modelVersion: 2 };
    const prior = f.config.provider_catalog.providers[0]!, oldModel = prior.models[0]!;
    const model = { ...oldModel, version: 2, protocols: [{ ...oldModel.protocols[0]!, family: CODEX_FAMILY }] };
    const catalog = { ...f.config.provider_catalog, revision: 'codex-fixture', providers: [{ ...prior, models: [model] }] };
    const bindingDigest = createHash('sha256').update(encodeModelBindingDefinition({ encodingVersion: 1, provider: { id: prior.id, version: prior.version }, model })).digest('hex');
    const profile = { ...f.config.provider_invocation_profiles.profiles[0]!, reference, bindingDigest, protocol: { family: CODEX_FAMILY, version: 'v1' } };
    await writeFile(join(f.project, '.deckent/config.json'), JSON.stringify({ ...f.config, provider_catalog: catalog, provider_invocation_profiles: { schemaVersion: 1, profiles: [profile] },
      terminal: { ...f.config.terminal, chat: { ...f.config.terminal.chat, reference } } })); clearConfigCache();
    const activation = new ModelActivationApplication({ verify: async () => ({ ...readLocalOsIdentity(), scopeIds: ['s'] }) },
      { authorize: async () => ({ revision: 'seed', ruleId: 'seed' }) }, new ModelBindingApplication({ read: async () => catalog }),
      () => openSqliteModelActivationStore(f.path, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' }), () => 1);
    await activation.admit({ schemaVersion: 1, action: 'activate', commandId: 'activate-codex', scopeId: 's', reference, expectedRevision: 0, catalogRevision: catalog.revision,
      expectedBinding: { encodingVersion: 1, algorithm: 'sha256', digest: bindingDigest } });
    const policyPath = join(f.data, 'policy.json'), policy = JSON.parse(await readFile(policyPath, 'utf8'));
    policy.grants.find((grant: { id: string }) => grant.id === 'invocation').resource.ids = [modelInvocationTargetId(reference)];
    await writeFile(policyPath, JSON.stringify(policy));
    const result = await planRun(f.project, { ...command, commandId: 'plan-codex' }, f.options);
    expect(result.proposal.proposal.source).toMatchObject({ kind: 'model', contribution: { billingAxis: 'subscription' } });
    const calls = (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { mode: string; argv: string[]; stdin?: string }).filter(row => row.mode === 'call');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.argv).toEqual(expect.arrayContaining(['exec', '--json', '--sandbox', 'read-only', '--model', MODEL]));
    expect(calls[0]!.argv.some(arg => arg.includes('mcp_servers.'))).toBe(false);
    expect(calls[0]!.stdin).toContain(command.intent);
    expect(f.posts).toBe(0);
  });
});
