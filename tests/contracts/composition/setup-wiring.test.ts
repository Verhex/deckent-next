import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planSetup, SetupStageRegistry, type SetupObservation, type SetupStage } from '#engine/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import * as platform from '#platform/index.js';
import { verifiedFirstPublicationPolicy, openPermissionModesInstallation } from '#composition/core/installation/index.js';
import { configuredPolicyTemplateUpgrade } from '#composition/core/approvals/index.js';
import { loadConfigLanguage, observeBootstrapState, encodeBootstrapJournal, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { firstRunExecutionRules, OWNER_BASELINE_DEFAULT_FAMILIES, policyFileSchema } from '#domain/index.js';
import { PROJECT_INSTRUCTION_SETUP_FAMILY } from '#surfaces/core/project-instructions/index.js';
import { createSetupController, setupInitCommand, type SetupApplyResult, type SetupCommandContext } from '#surfaces/core/setup/index.js';
import { closedLedgers } from '../support/ledger-sides.js';
import { unsetRunnerMarkers } from '../support/person-env.js';

/**
 * I-S3: every `deckent init` stage reaches its existing owner. The real binary (dist) in a throwaway folder and HOME drives the unattended
 * path; the composition port is called directly for the refusals; the window controller is driven without Ink. Requires `npm run build`.
 */
const execute = promisify(execFile);
const cli = resolve('dist/composition/core/cli/internal/entry.js');
const ELIGIBLE = ['installation.policy-template', 'config.set'];
const roots: string[] = [];
beforeEach(unsetRunnerMarkers); // M1: an in-process person journey: the runner's own markers are not this person's
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'deckent-i-s3-')); roots.push(base);
  const root = join(base, 'erp-demo'), home = join(base, 'home'), empty = join(base, 'no-tools');
  for (const dir of [root, home, empty]) await mkdir(dir, { recursive: true });
  // A clean environment (the runner may itself run inside an AI agent or CI): no agent marker, English, no Deckent variables.
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LANG: 'en_US.UTF-8', TERM: 'dumb' };
  const run = async (args: readonly string[], extra: NodeJS.ProcessEnv = {}) => execute(process.execPath, [cli, ...args], { cwd: root, env: { ...env, ...extra },
    timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).then(result => ({ code: 0, ...result }), (error: { code?: number; stdout?: string; stderr?: string }) =>
    ({ code: error.code ?? -1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }));
  type Document = { stages: { id: string; state: string; operation: { id: string } | null }[]; apply: { requested: boolean; results: SetupApplyResult[] } };
  const document = (stdout: string) => JSON.parse(stdout) as Document;
  return { base, root, home, empty, env, run, document };
}
const digest = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');

describe.skipIf(process.platform !== 'linux')('I-S3 deckent init: unattended --yes through the real owners (real binary)', () => {
  it('SETUPUX: a Git project without a host CLI still offers worker setup, and its rights card previews the doctor families', async () => {
    const f = await fixture();
    expect((await f.run(['init', '--yes', '--scope', 'erp-demo'])).code).toBe(0);
    expect(await configuredSetup({}).inspectCodingRepository(f.root, { env: f.env })).toMatchObject({ state: 'skipped', reason: { code: 'setup.coding.notRepository' } });
    await execute('git', ['init'], { cwd: f.root });
    await symlink((await execute('which', ['git'])).stdout.trim(), join(f.empty, 'git'));
    const families: string[][] = [];
    const host = { openOwnerBaselineInstallation: async (_root: string, _scope: string, input: { families: string[] }) => {
      families.push(input.families); return { status: 'preview', expect: 'd'.repeat(64), added: [{}] }; } };
    const port = await configuredSetup(host).openOnboarding(f.root, 'erp-demo', '', { env: { ...f.env, PATH: f.empty } });
    const view = await port.observe({});
    expect(await configuredSetup({}).inspectCodingRepository(f.root, { env: { ...f.env, PATH: f.empty } }))
      .toMatchObject({ state: 'skipped', reason: { code: 'setup.coding.noCommitsInfo' } });
    expect(view.folderFacts.kind).toBe('coding');
    // Opening setup takes no reading that only install stages use (doctor, the start mode's stage facts): the onboarding plan is the same without them.
    expect(view.observation.check).toEqual({ state: 'not-run' });
    const setup = configuredSetup(host), plans = await Promise.all([{}, { phase: 'onboarding' as const }].map(async phase => {
      const observed = await setup.observeSetup(f.root, { env: { ...f.env, PATH: f.empty }, person: true, ...phase });
      return { check: observed.observation.check.state, digest: planSetup(observed.observation, { schemaVersion: 2, values: {} }, observed.registry, { phase: 'onboarding' }).planDigest };
    }));
    expect(plans[0]!.check).not.toBe('not-run'); expect(plans[1]!.check).toBe('not-run'); expect(plans[1]!.digest).toBe(plans[0]!.digest);
    expect(view.hosts.every(row => row.cli !== 'found')).toBe(true);
    expect(view.plan.stages.find(row => row.id === 'coding:first-commit')).toMatchObject({ state: 'ready' });
    expect(view.plan.stages.find(row => row.id === 'work:kind')).toMatchObject({ state: 'needs-answer' });
    expect(families).toEqual([OWNER_BASELINE_DEFAULT_FAMILIES]);
  }, 120_000);

  it('--yes --scope in a pipe: fresh policy and language through their owners; a second run applies nothing', async () => {
    await access(cli);
    const f = await fixture();
    const first = await f.run(['init', '--yes', '--scope', 'erp-demo', '--lang', 'tr', '--json']);
    expect(first.code, first.stderr).toBe(0);
    const one = f.document(first.stdout);
    expect(one.apply.results[0]).toMatchObject({ registration: { status: 'witness-required', nextCommand: 'deckent terminal attach --register --scope erp-demo --apply' } });
    for (const [lang, notice] of [['en', 'This installation was not registered as shared.'], ['tr', 'Bu kurulum ortak kurulum olarak kaydedilmedi.']] as const) {
      const fresh = await fixture();
      const plain = await fresh.run(['init', '--yes', '--scope', 'erp-demo', '--lang', lang]);
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout).toContain(notice);
      expect(plain.stdout).toContain('deckent terminal attach --register --scope erp-demo --apply');
    }
    expect(JSON.parse(first.stdout).executionPermission).toMatchObject({ key: 'setup.aiExecution.notAdded', params: { command: 'deckent policy upgrade --template current --only ai-execution --scope erp-demo --preview' } });
    expect(one.apply.results.map(result => [result.stage, result.operation, result.status])).toEqual([['core:policy', 'installation.policy-template', 'applied'],
      ['core:language', 'config.set', 'applied']]);
    const state = (doc: Document, id: string) => doc.stages.find(stage => stage.id === id)?.state;
    expect([state(one, 'core:policy'), state(one, 'core:language'), state(one, 'core:folder')]).toEqual(['done', 'done', 'done']);
    // A62-ONCE: the selected personal language belongs to the global layer; opening B only observes it.
    const policy = join(f.root, '.deckent', 'policy.json');
    expect(await readFile(policy, 'utf8')).toContain('erp-demo');
    const firstPolicy = JSON.parse(await readFile(policy, 'utf8'));
    expect(firstPolicy.grants.filter((rule: { id: string }) => rule.id.startsWith('first-run-mcp-propose-'))).toHaveLength(4);
    expect(firstPolicy.grants.some((rule: { id: string }) => rule.id.startsWith('first-run-mcp-progress-'))).toBe(false);
    const projectConfig = join(f.root, '.deckent', 'config.json'), globalConfig = join(f.home, '.deckent', 'config.json');
    expect(JSON.parse(await readFile(globalConfig, 'utf8'))).toMatchObject({ language: 'tr' });
    expect(JSON.parse(await readFile(projectConfig, 'utf8'))).not.toHaveProperty('language');
    const sibling = join(f.base, 'second-project'); await mkdir(sibling);
    const globalBefore = await digest(globalConfig);
    expect(await loadConfigLanguage(sibling, { env: f.env })).toBe('tr');
    expect(await readdir(sibling)).toEqual([]);
    expect(await digest(globalConfig)).toBe(globalBefore);
    // Never anything but the two eligible operations, never the Docker install (no person answers in a pipe).
    expect(one.apply.results.every(result => ELIGIBLE.includes(result.operation))).toBe(true);
    expect(one.stages.some(stage => stage.operation?.id === 'execution-environment.install')).toBe(false);
    const before = await digest(policy);
    const second = await f.run(['init', '--yes', '--scope', 'erp-demo', '--json']);
    expect(second.code, second.stderr).toBe(0);
    const two = f.document(second.stdout);
    // Done stages are detected again, not remembered: the policy and language are not applied a second time.
    expect([state(two, 'core:policy'), state(two, 'core:language')]).toEqual(['done', 'done']);
    expect(two.apply.results).toEqual([]);
    expect(await digest(policy)).toBe(before);
    expect(await digest(globalConfig)).toBe(globalBefore);
    // Legacy project overrides are read as authored, never promoted to the user's other projects on a rerun.
    const authored = JSON.parse(await readFile(projectConfig, 'utf8')) as Record<string, unknown>;
    await writeFile(projectConfig, JSON.stringify({ ...authored, language: 'en' }));
    const legacyBefore = await digest(projectConfig);
    const legacy = await f.run(['init', '--yes', '--scope', 'erp-demo', '--json']);
    expect(legacy.code, legacy.stderr).toBe(0);
    expect(f.document(legacy.stdout).apply.results).toEqual([]);
    expect(await loadConfigLanguage(f.root, { env: f.env })).toBe('en');
    expect(await digest(projectConfig)).toBe(legacyBefore);
    expect(await digest(globalConfig)).toBe(globalBefore);
    expect(await loadConfigLanguage(sibling, { env: f.env })).toBe('tr');
  }, 180_000);

  it('SOLO-PROFILE: the solo selection goes through the same governed writer as team (global layer, never --yes); the next observation reads it done', async () => {
    await access(cli);
    const f = await fixture();
    expect((await f.run(['init', '--yes', '--scope', 'erp-demo'])).code).toBe(0);
    // `--yes` (INIT-D5) never writes the profile: without a person the answer is solo, ready to apply, and the doctor still asks for it.
    const stages = async () => (JSON.parse((await f.run(['init', '--json'])).stdout) as { stages: SetupStage[] }).stages;
    const ready = (await stages()).find(stage => stage.id === 'core:profile')!;
    expect(ready).toMatchObject({ state: 'ready', autoEligible: false, operation: { id: 'identity-profile.preview', input: { scopeId: 'erp-demo', profile: { id: 'core:solo', version: 1 } } } });
    expect((await f.run(['doctor'])).stdout).toMatch(/warning\s+No identity profile selected\./u);
    // alpha.55.1: `identity.profile` is protected — off a person's terminal the stage is refused by name and nothing is written.
    expect(await configuredSetup({}, { attest: async () => false }).applySetupStage(f.root, ready, { env: f.env, scopeId: 'erp-demo' }))
      .toEqual({ stage: 'core:profile', operation: 'identity-profile.preview', status: 'refused', code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect((JSON.parse(await readFile(join(f.home, '.deckent', 'config.json'), 'utf8').catch(() => '{}')) as Record<string, unknown>)['identity']).toBeUndefined();
    // The person in the window (the terminal witness attests) applies it.
    const result = await configuredSetup({}, { attest: async () => true }).applySetupStage(f.root, ready, { env: f.env, scopeId: 'erp-demo' });
    expect(result).toEqual({ stage: 'core:profile', operation: 'identity-profile.preview', status: 'applied' });
    expect(JSON.parse(await readFile(join(f.home, '.deckent', 'config.json'), 'utf8'))).toMatchObject({ identity: { profile: { id: 'core:solo', version: 1 } } });
    // Nothing in the folder's own configuration: the selection is the user's, as `config set identity.profile --global`.
    expect((JSON.parse(await readFile(join(f.root, '.deckent', 'config.json'), 'utf8')) as Record<string, unknown>)['identity']).toBeUndefined();
    expect((await stages()).find(stage => stage.id === 'core:profile')).toMatchObject({ state: 'done', reason: { code: 'setup.reason.profileConfigured', params: { profile: 'core:solo' } },
      operation: null, cli: null });
    expect((await f.run(['doctor'])).stdout).toMatch(/ok\s+Identity profile: Solo/u);
  }, 180_000);

  it('an AI agent environment: the plan only without --yes, never a Docker install offer, nothing written to the folder', async () => {
    await access(cli);
    const f = await fixture();
    // No docker on PATH: the person-only install offer must still never reach an agent.
    const plan = await f.run(['init'], { CLAUDECODE: '1', PATH: f.empty });
    expect(plan.code, plan.stderr).toBe(0);
    const doc = f.document(plan.stdout);
    expect(doc.apply).toEqual({ requested: false, results: [] });
    expect(doc.stages.find(stage => stage.id === 'execution:runtime')).toBeUndefined();
    expect(await readdir(f.root)).toEqual([]);
    // The same without an agent marker: `--json` and `--yes` are never a person answering, so no install offer either (I-D2 delta §1).
    for (const args of [['init', '--json'], ['init', '--yes', '--scope', 'erp-demo', '--json']]) {
      const document = f.document((await f.run(args, { PATH: f.empty })).stdout);
      expect(document.stages.find(stage => stage.id === 'execution:runtime'), args.join(' ')).toBeUndefined();
    }
    const yes = await f.run(['init', '--yes', '--scope', 'erp-demo'], { CLAUDECODE: '1', PATH: f.empty });
    const applied = f.document(yes.stdout);
    expect(applied.apply.results.every(result => ELIGIBLE.includes(result.operation)), yes.stdout).toBe(true);
    expect(applied.stages.some(stage => stage.operation?.id === 'execution-environment.install')).toBe(false);
  }, 180_000);

  it('a hand-built policy is left as it is: the stage is skipped, its bytes stay, and the next stage that needs it is refused by name', async () => {
    await access(cli);
    const f = await fixture();
    await mkdir(join(f.root, '.deckent'), { recursive: true });
    const policy = join(f.root, '.deckent', 'policy.json');
    await writeFile(policy, '{"hand":"built"}\n');
    const before = await digest(policy);
    const result = await f.run(['init', '--yes', '--scope', 'erp-demo', '--json']);
    const doc = f.document(result.stdout);
    expect(doc.stages.find(stage => stage.id === 'core:policy')?.state).toBe('skipped');
    expect(doc.apply.results.map(item => item.operation)).not.toContain('installation.policy-template');
    // The language write needs a valid policy: its owner refuses, the call stops with the stage named, and nothing else is written.
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('core:language');
    expect(await digest(policy)).toBe(before);
    expect((await readdir(join(f.root, '.deckent'))).sort()).toEqual(['policy.json']);
  }, 180_000);
});

describe('I-S3 apply port: stages that take the terminal are refused off the window, nothing half-run', () => {
  const stage = (id: string, operation: string, input: Record<string, string> = { scopeId: 'erp-demo' }): SetupStage => ({ id, namespace: id.split(':')[0]!, phase: id === 'core:policy' ? 'install' : 'onboarding', title: 'setup.stage.policy',
    state: 'ready', reason: { code: 'setup.reason.policyUpgrade', params: {} }, operation: { id: operation, version: 1, input }, question: null, default: null, cli: null, autoEligible: false });
  it.each([['core:policy', 'installation.policy-upgrade'], ['execution:runtime', 'execution-environment.install'], ['core:model', 'model.connect'],
    ['instructions:bridges', 'project-instructions.initialize']])('%s (%s) → refused TERMINAL_TTY_REQUIRED, the folder stays empty', async (id, operation) => {
    const base = await mkdtemp(join(tmpdir(), 'deckent-i-s3-port-')); roots.push(base);
    const result = await configuredSetup({}).applySetupStage(base, stage(id, operation), { env: { HOME: base, PATH: '' } });
    expect(result).toEqual({ stage: id, operation, status: 'refused', code: 'TERMINAL_TTY_REQUIRED' });
    expect(await readdir(base)).toEqual([]);
  });
});

const base: SetupObservation = { schemaVersion: 2, environment: { platform: 'linux', node: 'supported' }, language: { configured: 'en', requested: null, system: 'en' },
  folder: { installation: 'present', homeRoot: false, configuredScope: 'erp-demo', suggestedScope: 'erp-demo' }, profile: { available: [{ id: 'core:solo', version: 1 }],
    selected: { id: 'core:solo', version: 1 } }, policy: { state: 'current' }, sandbox: { realm: 'bubblewrap', selfTest: 'ok', usernsRestricted: false }, model: { connections: 1 }, check: { state: 'not-run' },
  families: { instructions: { file: 'present', bridges: [] } } };
const registry = new SetupStageRegistry([PROJECT_INSTRUCTION_SETUP_FAMILY]);
function surface(apply: (stage: SetupStage) => SetupApplyResult['status'], observation: SetupObservation = base) {
  const applied: string[] = []; let out = '';
  const context: SetupCommandContext = { root: '/nonexistent/i-s3', env: { LANG: 'en_US.UTF-8' }, locale: 'en', stdout: { write: (text: string) => { out += text; } },
    stderr: { write: () => true }, stdin: { isTTY: false } as unknown as SetupCommandContext['stdin'], observeSetup: async () => ({ observation, registry }),
    applySetupStage: async (_root, stage) => { applied.push(stage.operation!.id); return { stage: stage.id, operation: stage.operation!.id, status: apply(stage), code: 'TERMINAL_TTY_REQUIRED' }; } };
  return { context, applied, out: () => out };
}

it('project instructions held back for an unconfirmed global folder say why and what runs next, in both languages', () => {
  for (const [held, code] of [['deckent terminal attach --register --scope p --apply', 'setup.instructions.held'], ['', 'setup.instructions.heldOther']] as const) {
    const stage = planSetup({ ...base, families: { instructions: { held } } }, undefined, registry).stages.find(row => row.id === 'instructions:bridges');
    expect(stage).toMatchObject({ state: 'blocked', reason: { code, params: held ? { command: held } : {} } });
    for (const locale of ['en', 'tr'] as const) expect(platform.t(code, { command: held }, locale)).toContain(held || 'deckent init');
  }
});

describe('I-S3 surface: refusals are typed and name the stage; the window never runs a terminal-taking owner inside itself', () => {
  it('--yes: a refused stage stops the call with SETUP_STAGE_REFUSED naming it, after the plan and its results are printed', async () => {
    const run = surface(() => 'refused', { ...base, policy: { state: 'absent' }, folder: { ...base.folder, installation: 'none' } });
    const error = await setupInitCommand(['init', '--yes', '--scope', 'erp-demo', '--json'], run.context).then(() => null, (failure: { code?: string; params?: Record<string, unknown> }) => failure);
    expect(error?.code).toBe('SETUP_STAGE_REFUSED');
    expect(error?.params).toMatchObject({ stage: 'core:policy', code: 'TERMINAL_TTY_REQUIRED' });
    expect(run.applied).toEqual(['installation.policy-template']);
    expect((JSON.parse(run.out()) as { apply: { results: SetupApplyResult[] } }).apply.results).toEqual([{ stage: 'core:policy', operation: 'installation.policy-template', status: 'refused', code: 'TERMINAL_TTY_REQUIRED' }]);
  });

  it('the window closes for a terminal-taking stage (the final check runs the human doctor) instead of calling the apply port inside it', async () => {
    const run = surface(() => 'applied');
    const controller = createSetupController({ context: run.context, root: '/x', locale: 'en', observed: { observation: base, registry }, flags: { json: false, yes: false } });
    expect(controller.model().rows.find(row => row.startsWith('>'))).toMatch(/Final check/u);
    expect(controller.model().options.map(option => option.id)).toEqual(['apply', 'later']);
    expect(await controller.step('apply')).toBeNull();
    expect(run.applied).toEqual([]);
  });

  it('SOLO-PROFILE: a person who answers solo applies it like any profile, through the apply port (it was never applied before)', async () => {
    const unsaved = { ...base, profile: { available: base.profile.available } };
    const run = surface(() => 'applied', unsaved);
    const controller = createSetupController({ context: run.context, root: '/x', locale: 'en', observed: { observation: unsaved, registry }, flags: { json: false, yes: false } });
    await controller.step('core:solo');
    expect(controller.model().rows.find(row => row.startsWith('>'))).toMatch(/Who uses this installation · ready/u);
    expect(controller.model().options.map(option => option.id)).toEqual(['apply', 'later']);
    await controller.step('apply');
    expect(run.applied).toEqual(['identity-profile.preview']);
    // The fake observation still has no saved profile: the stage is put off for this window, never offered again in a loop.
    expect(controller.model().rows.find(row => row.startsWith('>'))).toMatch(/Final check/u);
  });

  it('an applied stage that is still open after the fresh observation is put off, never offered again in a loop', async () => {
    const pending = { ...base, model: { connections: 0 }, language: { configured: null, requested: null, system: 'en' as const } };
    const run = surface(() => 'applied', pending);
    const controller = createSetupController({ context: run.context, root: '/x', locale: 'en', observed: { observation: pending, registry }, flags: { json: false, yes: false } });
    await controller.step('en');
    expect(controller.model().rows.find(row => row.startsWith('>'))).toMatch(/Language/u);
    await controller.step('apply');
    expect(run.applied).toEqual(['config.set']);
    // The observation still says "not configured" (a fake port): the stage is put off; the window moves on.
    // The profile is saved and model connection belongs to onboarding, so init goes on to its read-only final check.
    expect(controller.model().rows.find(row => row.startsWith('>'))).toMatch(/Final check/u);
    expect(controller.model().options.map(option => option.id)).toEqual(['apply', 'later']);
    expect(await controller.step('apply')).toBeNull();
    expect(run.applied).toEqual(['config.set']);
  });
});


describe.skipIf(process.platform !== 'linux')('119-C2 setup execution permission notice', () => {
  it('names each managed execution rule once in English and Turkish and marks the notice for wrapping', async () => {
    const f = await fixture();
    const scope = 'erp-demo';
    const initialized = await f.run(['init', '--yes', '--scope', scope, '--lang', 'en', '--json']);
    expect(initialized.code, initialized.stderr).toBe(0);
    const path = productResourcePath(resolveProductLayout({ projectRoot: f.root }), 'policy');
    const policy = policyFileSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    const { wanted } = firstRunExecutionRules([], { issuer: hostname(), subject: String(userInfo().uid) }, [scope]);
    await writeFile(path, JSON.stringify({ ...policy, grants: [...policy.grants, ...wanted] }), { mode: 0o600 });

    const previewSetupExecutionPermission: NonNullable<SetupCommandContext['previewSetupExecutionPermission']> = async (root, scopeId, options) =>
      configuredPolicyTemplateUpgrade(root, scopeId, options, { mode: 'preview', only: 'ai-execution', reason: 'observe' },
        await verifiedFirstPublicationPolicy(root, scopeId, options));
    const upgradePolicyTemplate = vi.fn<NonNullable<SetupCommandContext['upgradePolicyTemplate']>>();
    const en = 'Execution permissions are already covered: first-run-mcp-progress-run-reserve, first-run-mcp-progress-run-cancel, first-run-mcp-progress-attempts. Managed rollback leaves custom or role permissions in place.';
    const tr = 'Yürütme izinleri zaten karşılanıyor: first-run-mcp-progress-run-reserve, first-run-mcp-progress-run-cancel, first-run-mcp-progress-attempts. Yönetilen izinleri geri almak, özel veya rol üzerinden verilen izinleri kaldırmaz.';
    const noSideFiles = await closedLedgers(join(f.root, '.deckent/state/ledger.db'));
    for (const [locale, notice] of [['en', en], ['tr', tr]] as const) {
      const run = surface(() => 'refused');
      const context = { ...run.context, env: f.env, upgradePolicyTemplate, previewSetupExecutionPermission };
      const controller = createSetupController({ context, root: f.root, locale, observed: { observation: base, registry }, flags: { json: false, yes: false } });
      expect(await controller.offerExecution()).toBe(true); await noSideFiles();
      expect(run.out()).toBe(`${notice}\n`);
      expect(controller.model()).toMatchObject({ rows: expect.arrayContaining([notice]), wrapNotice: true });
    }
    expect(upgradePolicyTemplate).not.toHaveBeenCalled();
  }, 120_000);
});

describe.skipIf(process.platform !== 'linux')('119 verified first-publication root', () => {
  it('proves a fresh origin across non-execution writes; rejects unproved journals and changes no bytes', async () => {
    const f = await fixture();
    expect((await f.run(['init', '--yes', '--scope', 'erp-demo', '--lang', 'en', '--json'])).code).toBe(0);
    const tree = async () => {
      const walk = async (dir: string): Promise<unknown> => Promise.all((await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)).map(async entry =>
        [entry.name, entry.isDirectory() ? await walk(join(dir, entry.name)) : (await readFile(join(dir, entry.name))).toString('hex')]));
      return JSON.stringify(await walk(f.base));
    };
    const before = await tree(), root = await verifiedFirstPublicationPolicy(f.root, 'erp-demo', { env: f.env });
    expect(root).not.toBeNull(); expect(await tree()).toBe(before);
    const preview = async () => configuredPolicyTemplateUpgrade(f.root, 'erp-demo', { env: f.env },
      { mode: 'preview', only: 'ai-execution', reason: 'observe' }, await verifiedFirstPublicationPolicy(f.root, 'erp-demo', { env: f.env }));
    expect(await preview()).toMatchObject({ executionHistory: 'never' });
    expect(await configuredPolicyTemplateUpgrade(f.root, 'erp-demo', { env: f.env }, { mode: 'preview', only: 'ai-execution', reason: 'governed CLI' })).toMatchObject({ executionHistory: 'unknown' });
    const modes = async (modes: readonly string[]) => openPermissionModesInstallation(f.root, 'erp-demo', { modes, apply: true }, { env: f.env }, process.getuid?.(), { attest: async () => true });
    expect(await modes(['full-auto'])).toMatchObject({ status: 'applied' });
    expect(await modes([])).toMatchObject({ status: 'applied' });
    expect(await preview()).toMatchObject({ executionHistory: 'never' });
    const afterWrites = await tree(); await verifiedFirstPublicationPolicy(f.root, 'erp-demo', { env: f.env }); expect(await tree()).toBe(afterWrites);
    expect(await verifiedFirstPublicationPolicy(f.root, 'other', { env: f.env })).toBeNull();
    const path = productResourcePath(resolveProductLayout({ projectRoot: f.root }), 'installationJournal');
    const original = await readFile(path, 'utf8'), observed = await observeBootstrapState(f.root);
    const { checksum: ignored, ...payload } = observed.record!; void ignored;
    // Distinct risks: another plan, adopted bytes, relocated resource paths and no retained journal.
    await writeFile(path, encodeBootstrapJournal({ ...payload, planDigest: 'f'.repeat(64) }));
    expect(await preview()).toMatchObject({ executionHistory: 'unknown' });
    await writeFile(path, encodeBootstrapJournal({ ...payload, resources: payload.resources.map(item => item.resource === 'bindings' ? { ...item, preimageDigest: item.targetDigest } : item) }));
    expect(await preview()).toMatchObject({ executionHistory: 'unknown' });
    await writeFile(path, encodeBootstrapJournal({ ...payload, resources: payload.resources.map(item => ({ ...item, path: join(f.base, 'relocated', item.resource) })) }));
    expect(await preview()).toMatchObject({ executionHistory: 'unknown' });
    await rm(path); expect(await preview()).toMatchObject({ executionHistory: 'unknown' });
    await writeFile(path, original, { mode: 0o600 });
    const observer = vi.spyOn(platform, 'observeBootstrapState');
    observer.mockResolvedValue({ ...observed, generation: 'changed' });
    observer.mockResolvedValueOnce(observed);
    try { expect(await verifiedFirstPublicationPolicy(f.root, 'erp-demo', { env: f.env })).toBeNull(); } finally { observer.mockRestore(); }
    const archive = join(f.root, '.deckent', 'audit', 'authority-revisions');
    await rm(archive, { recursive: true }); expect(await preview()).toMatchObject({ executionHistory: 'unknown' });
  }, 120_000);
});
