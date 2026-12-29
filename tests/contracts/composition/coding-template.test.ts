import { inspectConfiguredPermitCoverage } from '#composition/core/runs/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { classReviewLines } from '#surfaces/core/config/index.js';
import { permitCoverageRows } from '#engine/index.js';
import { witnessedModelActivation } from '../support/witnessed-model-activation.js';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir, hostname, userInfo } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureNativeCodingTemplate } from '#composition/core/native-coding/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { applyModelCatalog, createRun, inspectModelCatalog } from '../../../src/index.js';
import { compileNativeCodingDockerProfile, nativeCodingTemplateBase } from '#adapters/index.js';
import { clearConfigCache, loadConfig, sha256, t } from '#platform/index.js';
import { CORE_WORK_CLASSES, encodeExecutionProfileDefinition } from '#domain/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { seedCatalog } from '../support/model-catalog.js';
const SEED_CHANNEL = 'codex-cli-subscription'; // owner 2026-11-08: Claude has no Docker template; the template journey runs on Codex

const roots: string[] = [];
/** alpha.55.1: an apply writes the protected `admission` root, so these cases run as the witnessed person at a terminal. */
const person = { witness: { attest: async () => true } };
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const imageId = `sha256:${'a'.repeat(64)}`;
const docker = { executable: 'docker', imageId, memoryBytes: 268435456, cpus: 1, pids: 64,
  logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
const { executable, ...taskDocker } = docker; void executable;
const pin = compileNativeCodingDockerProfile({ id: 'admitted', version: 1, adapter: { id: 'docker', version: 2 },
  parameters: { ...taskDocker, argv: ['unused'] } },
{ schemaVersion: 4, provider: 'codex', cliVersion: 'codex-cli 0.159.2', discovery: { schemaVersion: 1, mode: 'repository' },
  permissionMode: 'unattended', model: { channelId: SEED_CHANNEL, modelId: 'gpt-6.1-sol', auxiliaryModelIds: [] },
  composition: { schemaVersion: 1, task: 'fixture', scope: 'note.txt', acceptance: 'fixture' } });
const registry = { schemaVersion: 1, revision: 'before-template', profiles: [pin], kinds: [{ kind: 'prepared', profile: { id: pin.id, version: 1 } }],
  evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] };
const request = { provider: 'codex', kind: 'feature', apply: false };
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'coding-template-')); roots.push(root);
  const options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } };
  await applyPolicyTemplateInstallation(root, 's');
  const path = join(root, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
  config.terminal = { ...config.terminal, scopeId: 's' };
  config.execution = { docker, git: { gitExecutable: 'git', timeoutMs: 5000 } };
  config.admission = { registry, poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order' };
  await writeFile(path, JSON.stringify(config)); clearConfigCache();
  const opened = await openConfiguredAttemptStore(root, options);
  await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } }); opened.store.close();
  const policyPath = join((await loadConfig(root, options)).productLayout.root, 'policy.json');
  const policy = JSON.parse(await readFile(policyPath, 'utf8'));
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  policy.grants.push({ id: 'template-test-run', effect: 'allow', actions: ['create', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: 'all' } },
    { id: 'template-test-pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } });
  await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 });
  const backups = async () => (await readdir(join(root, '.deckent'))).filter(name => name.includes('.bak.')).sort();
  const auditCount = () => { const db = new DatabaseSync(opened.path, { readOnly: true }); try { return Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!.n); } finally { db.close(); } };
  const mutate = async (edit: (value: typeof config) => void) => { const value = JSON.parse(await readFile(path, 'utf8')); edit(value); await writeFile(path, JSON.stringify(value)); clearConfigCache(); };
  return { root, path, options, policyPath, backups, auditCount, mutate };
}

describe.skipIf(process.platform === 'win32')('guided coding template proposal', () => {
  it('preview/apply preserve exact profile bytes, old rows, CAS backup/audit and an unchanged repeat', async () => {
    const f = await setup(), before = await readFile(f.path, 'utf8'), audits = f.auditCount(), backups = await f.backups();
    const preview = await configureNativeCodingTemplate(f.root, request, f.options, person);
    expect(preview.status).toBe('preview'); expect(preview.write).toBeNull();
    expect(preview.expect).toBe(sha256(before));
    expect(await readFile(f.path, 'utf8')).toBe(before); expect(f.auditCount()).toBe(audits); expect(await f.backups()).toEqual(backups);
    nativeCodingTemplateBase(preview.profile);
    expect(preview.profile.parameters).toMatchObject({ docker: taskDocker, invocation: { provider: 'codex', cliVersion: 'codex-cli 0.159.2' } });
    const invocation = preview.profile.parameters['invocation'] as Record<string, unknown>;
    for (const field of ['model', 'prompt', 'effort']) expect(invocation).not.toHaveProperty(field);
    for (const field of ['argv', 'nativeSubscription', 'executable']) expect(preview.profile.parameters['docker']).not.toHaveProperty(field);
    const concurrent = `${before}\n`;
    await writeFile(f.path, concurrent);
    await mkdir(join(f.root, 'global'), { recursive: true });
    await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ language: 'tr' }));
    clearConfigCache();
    const applied = await configureNativeCodingTemplate(f.root, { ...request, apply: true, digest: preview.digest }, f.options, person);
    const saved = JSON.parse(await readFile(f.path, 'utf8')).admission.registry;
    expect(saved).toEqual(preview.registry); expect(applied.registry).toEqual(preview.registry);
    expect(encodeExecutionProfileDefinition(saved.profiles.at(-1))).toBe(encodeExecutionProfileDefinition(preview.profile));
    expect(saved.profiles[0]).toEqual(pin); expect(saved.kinds[0]).toEqual(registry.kinds[0]);
    expect(saved.evaluators).toEqual(registry.evaluators); expect(saved.revision).not.toBe(registry.revision);
    expect(applied.write?.beforeDigest).toBe(sha256(concurrent)); expect(await readFile(applied.write!.backupPath!, 'utf8')).toBe(concurrent);
    expect(f.auditCount()).toBe(audits + 1);
    const after = await readFile(f.path, 'utf8'), savedBackups = await f.backups();
    expect((await configureNativeCodingTemplate(f.root, { ...request, apply: true }, f.options, person)).status).toBe('unchanged');
    expect(await configureNativeCodingTemplate(f.root, { ...request, apply: true, digest: preview.digest }, f.options, person))
      .toMatchObject({ status: 'unchanged', registry: preview.registry, write: null });
    expect(await readFile(f.path, 'utf8')).toBe(after); expect(await f.backups()).toEqual(savedBackups); expect(f.auditCount()).toBe(audits + 1);
    const shared = await configureNativeCodingTemplate(f.root, { ...request, kind: 'another', apply: true }, f.options, person);
    expect(shared.registry.profiles).toHaveLength(2); expect(shared.registry.kinds).toHaveLength(3);
    const expanded = await readFile(f.path, 'utf8'), expandedBackups = await f.backups(), expandedAudits = f.auditCount();
    expect(await configureNativeCodingTemplate(f.root, { ...request, apply: true, digest: preview.digest }, f.options, person))
      .toMatchObject({ status: 'unchanged', registry: shared.registry, write: null });
    expect(await readFile(f.path, 'utf8')).toBe(expanded); expect(await f.backups()).toEqual(expandedBackups); expect(f.auditCount()).toBe(expandedAudits);

    const ordered = { ...request, kind: 'ordered' };
    const orderedPreview = await configureNativeCodingTemplate(f.root, ordered, f.options, person);
    await f.mutate(config => { config.admission.registry.kinds.reverse(); });
    const reordered = await readFile(f.path, 'utf8');
    await expect(configureNativeCodingTemplate(f.root, { ...ordered, apply: true, digest: orderedPreview.digest }, f.options, person))
      .rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect(await readFile(f.path, 'utf8')).toBe(reordered); expect(await f.backups()).toEqual(expandedBackups); expect(f.auditCount()).toBe(expandedAudits);

    const ask = vi.spyOn(await import('#surfaces/core/cli-human/index.js'), 'askCliCard');
    const writer = vi.spyOn(await import('#composition/core/config/index.js'), 'createConfiguredConfigApplication');
    const output = { en: '', tr: '' };
    const guided = (locale: keyof typeof output) => main(['coding', 'template', '--provider', ordered.provider, '--kind', ordered.kind, '--lang', locale], {
      root: f.root, env: f.options.env, stdin: { isTTY: true },
      stdout: { isTTY: true, write(chunk: string) { output[locale] += chunk; } },
      configureCodingTemplate: (root, input, options) => configureNativeCodingTemplate(root, input, options, person),
    });
    const effects = async () => ({ config: await readFile(f.path, 'utf8'), backups: await f.backups(), audits: f.auditCount() });
    let trExit: Awaited<ReturnType<typeof guided>> | undefined;
    let current = orderedPreview;
    let beforeApply: Awaited<ReturnType<typeof effects>> | undefined;
    try {
      // Keep both cards open on the same proposal while the other operator binds the new profile.
      ask.mockImplementationOnce(async () => {
        trExit = await guided('tr');
        return 'apply';
      }).mockImplementationOnce(async () => {
        await f.mutate(config => { config.execution.docker.memoryBytes *= 2; });
        current = await configureNativeCodingTemplate(f.root, { ...ordered, apply: true }, f.options, person);
        writer.mockClear();
        beforeApply = await effects();
        return 'apply';
      });
      expect([await guided('en'), trExit]).toEqual([0, 0]);
      const proposedProfile = `${orderedPreview.profile.id}@${orderedPreview.profile.version}`;
      expect(ask.mock.calls.map(([card]) => card.body)).toEqual([
        expect.arrayContaining([`Profile: ${proposedProfile}`]), expect.arrayContaining([`Profil: ${proposedProfile}`]),
      ]);
      expect(current.status).toBe('applied');
      expect(current.profile.id).not.toBe(orderedPreview.profile.id);
      expect(writer).not.toHaveBeenCalled();
      expect(await effects()).toEqual(beforeApply);
      const profile = `${current.profile.id}@${current.profile.version}`, kind = ordered.kind, revision = current.registry.revision;
      for (const [locale, heading, ...rows] of [
        ['en', "This operation made no configuration changes. The kind's current coding profile is shown below.", `Profile: ${profile}`, `Task kind: ${kind}`, `Registry revision: ${revision}`],
        ['tr', 'Bu işlem yapılandırmaya yazmadı. Görev türünün güncel kodlama profili aşağıda gösteriliyor.', `Profil: ${profile}`, `Görev türü: ${kind}`, `Kayıt revizyonu: ${revision}`],
      ] as const) {
        const [summary, ...details] = output[locale].trimEnd().split('\n');
        expect(details).toEqual(expect.arrayContaining(rows));
        expect.soft(summary).toBe(heading);
      }
    } finally {
      ask.mockRestore();
      writer.mockRestore();
    }
  });
});

describe.skipIf(process.platform === 'win32')('coding template configured producer and real CLI surface', () => {
  it.each([
    [{ ...request, provider: 'unknown' }, 'CODING_TEMPLATE_INPUT_INVALID'],
    [{ ...request, kind: ' bad ' }, 'CODING_TEMPLATE_INPUT_INVALID'],
    [{ ...request, image: 'tag:latest' }, 'CODING_TEMPLATE_INPUT_INVALID'],
    [{ ...request, model: 'alias' }, 'CODING_TEMPLATE_INPUT_INVALID'],
    [{ ...request, provider: 'cursor' }, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED'],
    [{ ...request, provider: 'claude' }, 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE'], // owner 2026-11-08: no Claude pin still names the closed Docker path
    [{ ...request, image: `sha256:${'b'.repeat(64)}` }, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED'],
    [{ ...request, kind: 'prepared' }, 'CODING_TEMPLATE_KIND_CONFLICT'],
  ])('refuses %j without writing', async (input, code) => {
    const f = await setup(), before = await readFile(f.path, 'utf8'), audits = f.auditCount(), backups = await f.backups();
    await expect(configureNativeCodingTemplate(f.root, { ...input, apply: true }, f.options, person)).rejects.toMatchObject({ code });
    expect(await readFile(f.path, 'utf8')).toBe(before); expect(f.auditCount()).toBe(audits); expect(await f.backups()).toEqual(backups);
  });

  it.each(['admission', 'execution'])('explains the missing %s prerequisite without inventing it', async section => {
    const f = await setup(); await f.mutate(config => { delete config[section]; }); const before = await readFile(f.path, 'utf8');
    await expect(configureNativeCodingTemplate(f.root, request, f.options, person)).rejects.toMatchObject({ code: section === 'admission' ? 'CODING_TEMPLATE_ADMISSION_REQUIRED' : 'CODING_TEMPLATE_IMAGE_REQUIRED' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
  });

  it.each(['poolId', 'executionSlots', 'inFlightSlots'])('explains an incomplete admission.%s without healing config', async key => {
    const f = await setup(); await f.mutate(config => { delete config.admission[key]; });
    const before = await readFile(f.path, 'utf8');
    await expect(configureNativeCodingTemplate(f.root, request, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_ADMISSION_REQUIRED' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
  });

  it('reports a missing image as a typed prerequisite and leaves invalid config bytes intact', async () => {
    const f = await setup(); await f.mutate(config => { delete config.execution.docker.imageId; });
    const before = await readFile(f.path, 'utf8');
    await expect(configureNativeCodingTemplate(f.root, request, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_IMAGE_REQUIRED' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
  });

  it('validates an existing registry before proposing any publication', async () => {
    const f = await setup(); await f.mutate(config => { config.admission.registry = { ...registry, kinds: [] }; });
    const before = await readFile(f.path, 'utf8');
    await expect(configureNativeCodingTemplate(f.root, { ...request, apply: true }, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_REGISTRY_INVALID' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
  });

  it('refuses ambiguous admitted pins and global registry overlays', async () => {
    const f = await setup(); await f.mutate(config => { const newer = { ...pin, id: 'newer', parameters: structuredClone(pin.parameters) }; (newer.parameters as unknown as { nativeSubscription: { preflight: { cliVersion: string } } }).nativeSubscription.preflight.cliVersion = '2.1.286';
      config.admission.registry.profiles.push(newer); config.admission.registry.kinds.push({ kind: 'newer', profile: { id: 'newer', version: 1 } }); });
    await expect(configureNativeCodingTemplate(f.root, request, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED' });
    await f.mutate(config => { config.admission.registry = registry; });
    await mkdir(join(f.root, 'global'), { recursive: true });
    await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ admission: { registry } }));
    await expect(configureNativeCodingTemplate(f.root, { ...request, apply: true }, f.options, person)).rejects.toMatchObject({ code: 'TOOLCHAIN_REGISTRY_LAYER_HOLD' });
  });

  it('refuses a CAS race and keeps the concurrent edit with no template backup or audit', async () => {
    const f = await setup(), backups = await f.backups(), audits = f.auditCount();
    const configureCodingTemplate = vi.fn((root: string, input: unknown, options: object) =>
      configureNativeCodingTemplate(root, input, options, { ...person, beforeWrite: () => f.mutate(config => { config.language = 'tr'; }) }));
    const cliHuman = await import('#surfaces/core/cli-human/index.js');
    const ask = vi.spyOn(cliHuman, 'askCliCard').mockResolvedValueOnce('apply');
    let stderr = '';
    try {
      const status = await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--lang', 'en'], {
        root: f.root, env: { ...f.options.env, NO_COLOR: '1' }, configureCodingTemplate, stdin: { isTTY: true, setRawMode() {} },
        stdout: { isTTY: true, write() {} }, stderr: { write(chunk: string) { stderr += chunk; } },
      });
      await expect(configureCodingTemplate.mock.results[1]!.value).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
      expect(status).toBe(78);
      expect(stderr.trim()).toBe('Error: Configuration changed concurrently; retry after the writer finishes. [CONFIG_CONCURRENT_REVISION_HOLD]');
    } finally { ask.mockRestore(); }
    expect(JSON.parse(await readFile(f.path, 'utf8'))).toMatchObject({ language: 'tr', admission: { registry } });
    expect(await f.backups()).toEqual(backups); expect(f.auditCount()).toBe(audits);
  });

  it.each(['docker', 'registry'])('refuses a concurrent global %s source without overwriting the project', async source => {
    const f = await setup(), before = await readFile(f.path, 'utf8'), backups = await f.backups(), audits = f.auditCount();
    // The folder is there from the start: one that appears during the race is refused for itself (global-folder-sign-in.test.ts).
    await mkdir(join(f.root, 'global'), { recursive: true });
    const beforeWrite = async () => {
      // Global-only execution values can affect a project whose Docker selection is inherited.
      await writeFile(join(f.root, 'global/config.json'), JSON.stringify(source === 'registry' ? { admission: { registry } } : { execution: { docker } }));
      if (source === 'docker') {
        const global = JSON.parse(await readFile(join(f.root, 'global/config.json'), 'utf8'));
        global.execution.docker.memoryBytes *= 2;
        await writeFile(join(f.root, 'global/config.json'), JSON.stringify(global));
      }
    };
    if (source === 'docker') {
      await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ execution: { docker } }));
      await f.mutate(config => { delete config.execution.docker; });
    }
    const project = source === 'docker' ? await readFile(f.path, 'utf8') : before;
    await expect(configureNativeCodingTemplate(f.root, { ...request, apply: true }, f.options, { ...person, beforeWrite })).rejects.toMatchObject({ code: source === 'registry' ? 'TOOLCHAIN_REGISTRY_LAYER_HOLD' : 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect(await readFile(f.path, 'utf8')).toBe(project); expect(await f.backups()).toEqual(backups); expect(f.auditCount()).toBe(audits);
  });

  it('keeps CLI flags strict and does not print existing registry profiles', async () => {
    const f = await setup(); let output = '', error = '';
    const context = { root: f.root, env: f.options.env, configureCodingTemplate: (root: string, input: unknown, options: object) => configureNativeCodingTemplate(root, input, options, person),
      stdout: { write: (chunk: string) => { output += chunk; return true; } }, stderr: { write: (chunk: string) => { error += chunk; return true; } } };
    const base = ['coding', 'template', '--provider', 'codex', '--kind', 'feature'];
    for (const extra of [[], ['--preview', '--apply'], ['--apply', '--apply'], ['--preview', '--model', 'alias'], ['--preview', '--provider', 'codex']]) {
      output = ''; expect(await main([...base, ...extra], context), error).toBe(2); expect(output).toBe('');
    }
    output = ''; expect(await main([...base, '--preview', '--json'], context), error).toBe(0);
    expect(JSON.parse(output)).not.toHaveProperty('registry'); expect(output).not.toContain('nativeSubscription'); expect(output).not.toContain('admitted');
    expect(JSON.parse(output)).toHaveProperty('expect'); expect(JSON.parse(output)).not.toHaveProperty('digest');
  });

  it.each(['deny', 'require-approval'])('preserves config/write %s without publication', async effect => {
    const f = await setup(), policy = JSON.parse(await readFile(f.policyPath, 'utf8'));
    for (const grant of policy.grants) if (grant.resource.kind === 'config') grant.effect = effect;
    await writeFile(f.policyPath, JSON.stringify(policy));
    const before = await readFile(f.path, 'utf8'), audits = f.auditCount(), backups = await f.backups();
    await expect(configureNativeCodingTemplate(f.root, { ...request, apply: true }, f.options, person)).rejects.toMatchObject({ code: effect === 'deny' ? 'POLICY_DENIED' : 'POLICY_APPROVAL_UNSUPPORTED' });
    expect(await readFile(f.path, 'utf8')).toBe(before); expect(await f.backups()).toEqual(backups); expect(f.auditCount()).toBe(audits);
  });

  it('CLI EN/TR preview/apply and a generated workInput kind pass real Run admission', async () => {
    const f = await setup();
    let output = '', error = '';
    const context = { root: f.root, env: f.options.env, configureCodingTemplate: (root: string, input: unknown, options: object) => configureNativeCodingTemplate(root, input, options, person),
      stdout: { write: (chunk: string) => { output += chunk; return true; } }, stderr: { write: (chunk: string) => { error += chunk; return true; } } };
    for (const locale of ['en', 'tr']) {
      output = ''; expect(await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--preview', '--lang', locale], context)).toBe(0);
      expect(output).toContain(locale === 'en' ? 'Coding template preview' : 'Kodlama şablonu önizlemesi');
    }
    // alpha.55.1: `--apply` writes the protected `admission.registry` — refused off a person's terminal (`--json`, a pipe), applied on one.
    const piped = await readFile(f.path, 'utf8');
    output = ''; error = ''; expect(await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--apply', '--json'], context)).not.toBe(0);
    expect(error).toContain('AUTHORITY_WITNESS_REQUIRED'); expect(await readFile(f.path, 'utf8')).toBe(piped);
    const terminal = { ...context, stdin: { isTTY: true }, stdout: { isTTY: true, columns: 120, write: (chunk: string) => { output += chunk; return true; } } };
    output = ''; expect(await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--apply'], terminal), error).toBe(0);
    expect((JSON.parse(await readFile(f.path, 'utf8')) as { admission: { registry: { kinds: { kind: string }[] } } }).admission.registry.kinds.map(entry => entry.kind)).toContain('feature');
    await applyModelCatalog(f.root, { schemaVersion: 1, commandId: 'catalog', scopeId: 's', action: 'register', catalog: await seedCatalog('codex-cli-subscription') }, f.options);
    await witnessedModelActivation('applyModelCatalog', f.root, f.options, { schemaVersion: 1, commandId: 'activate-channel', scopeId: 's', action: 'activate', channelId: SEED_CHANNEL, modelId: null, expectedRevision: 0 });
    // Law 6 (owner Q-L6): activating the channel already activates its fresh priced models, so the model needs no second activation.
    const channel = (await inspectModelCatalog(f.root, { schemaVersion: 1, scopeId: 's', channelId: SEED_CHANNEL }, f.options)).channels.find(row => row.access === 'allowed');
    expect(channel?.access === 'allowed' ? channel.models.find(row => row.modelId === 'gpt-6.1-sol')?.activation?.state : null).toBe('active');
    const result = await createRun(f.root, { schemaVersion: 1, commandId: 'run', scopeId: 's', runId: 'typed-input', graph: { schemaVersion: 3, revision: 1,
      tasks: [{ id: 't', kind: 'feature', dependencies: [], acceptanceCriteria: ['exit'], workInput: { schemaVersion: 1, task: 'Edit note.txt', scope: { paths: ['note.txt'] }, acceptance: 'note.txt updated',
        model: { channelId: SEED_CHANNEL, modelId: 'gpt-6.1-sol', auxiliaryModelIds: [] } } }],
      criterionDefinitions: [{ id: 'exit', version: 1, description: 'zero', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] } }, f.options);
    expect(result.admission.run.runId).toBe('typed-input'); expect(result.admission.run.tasks).toHaveLength(1);
  });
});

it.skipIf(process.platform === 'win32')('returns failure without applying when the template card or a guided picker is cancelled', async () => {
  const f = await setup(), before = await readFile(f.path, 'utf8');
  const configureCodingTemplate = vi.fn((root: string, input: Parameters<typeof configureNativeCodingTemplate>[1], options: object) =>
    configureNativeCodingTemplate(root, input, options, person));
  let stderr = '';
  const context = { root: f.root, env: f.options.env, configureCodingTemplate, stdin: { isTTY: true, setRawMode() {} },
    stdout: { isTTY: true, write() {} }, stderr: { write(chunk: string) { stderr += chunk; } } };
  const cliHuman = await import('#surfaces/core/cli-human/index.js');
  const ask = vi.spyOn(cliHuman, 'askCliCard').mockResolvedValueOnce('no').mockResolvedValue(null);
  const base = ['coding', 'template'], provider = ['--provider', 'codex'], kind = ['--kind', 'feature'];
  try {
    const declined = await main([...base, ...provider, ...kind], context);
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ options: [
      expect.objectContaining({ id: 'apply', role: 'yes' }), expect.objectContaining({ id: 'no', role: 'no' }),
    ] }), expect.anything());
    expect(configureCodingTemplate).toHaveBeenCalledExactlyOnceWith(f.root, expect.objectContaining({ apply: false }), expect.anything());
    expect(await readFile(f.path, 'utf8')).toBe(before);
    expect(declined).toBe(1);

    let updated: Buffer | undefined;
    ask.mockImplementationOnce(async card => {
      expect(card.body?.join('\n')).toContain('codex-cli 0.159.2');
      await f.mutate(config => { config.admission.registry.profiles[0].parameters.nativeSubscription.preflight.cliVersion = 'codex-cli 0.160.0'; });
      updated = await readFile(f.path);
      return 'apply';
    });
    const stale = await main([...base, ...provider, ...kind, '--lang', 'en'], context);
    expect.soft(stale).toBe(78);
    expect.soft(stderr).toContain('[CONFIG_CONCURRENT_REVISION_HOLD]');
    expect.soft(stderr).toContain('Configuration changed concurrently; retry after the writer finishes.');
    expect.soft(stderr).toContain('The proposal shown on the card has changed, so reopen the guide with deckent coding template to see the current proposal.');
    expect(t('error.CONFIG_CONCURRENT_REVISION_HOLD', {}, 'tr')).toBe('Config eşzamanlı değişti; yazıcı tamamlandıktan sonra yeniden deneyin.');
    expect(t('clisetup.coding.card.changed', {}, 'tr')).toBe('Kartta gösterilen öneri değiştiği için güncel öneriyi görmek üzere deckent coding template ile kılavuzu yeniden açın.');
    expect(updated?.equals(await readFile(f.path))).toBe(true);

    const otherImage = `sha256:${'b'.repeat(64)}`;
    await f.mutate(config => {
      config.admission.registry.profiles.push(
        { ...pin, id: 'other-image', parameters: { ...pin.parameters, imageId: otherImage } },
        { ...pin, id: 'other-provider', parameters: { ...pin.parameters,
          nativeSubscription: { ...(pin.parameters['nativeSubscription'] as object), provider: 'cursor' } } },
      );
      for (const id of ['other-image', 'other-provider']) config.admission.registry.kinds.push({ kind: id, profile: { id, version: 1 } });
    });
    configureCodingTemplate.mockClear();
    const pickerConfig = await readFile(f.path, 'utf8');
    for (const [flags, choices] of [
      [[], ['codex', 'cursor']], [provider, ['prepared', 'other-image', 'coding', 'codex-coding']], [[...provider, ...kind], [imageId, otherImage]],
    ] as const) {
      ask.mockClear();
      const cancelled = await main([...base, ...flags], context);
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]![0].options.map(option => option.id)).toEqual(choices);
      expect(cancelled, choices.join(', ')).toBe(1);
    }
    expect(configureCodingTemplate).not.toHaveBeenCalled();
    expect(await readFile(f.path, 'utf8')).toBe(pickerConfig);
  } finally { ask.mockRestore(); }
});

it.skipIf(process.platform === 'win32')('refuses a selected image with conflicting approved CLI versions before offering Apply', async () => {
  const f = await setup(), otherImage = `sha256:${'b'.repeat(64)}`;
  await f.mutate(config => {
    const nativeSubscription = pin.parameters['nativeSubscription'] as { preflight: object };
    config.admission.registry.profiles.push(
      { ...pin, id: 'different-cli-version', parameters: { ...pin.parameters,
        nativeSubscription: { ...nativeSubscription, preflight: { ...nativeSubscription.preflight, cliVersion: 'codex-cli 0.160.0' } } } },
      { ...pin, id: 'other-image', parameters: { ...pin.parameters, imageId: otherImage } },
    );
    for (const id of ['different-cli-version', 'other-image']) config.admission.registry.kinds.push({ kind: id, profile: { id, version: 1 } });
  });
  const before = await readFile(f.path, 'utf8'), audits = f.auditCount();
  const configureCodingTemplate = vi.fn(configureNativeCodingTemplate);
  const cliHuman = await import('#surfaces/core/cli-human/index.js');
  const ask = vi.spyOn(cliHuman, 'askCliCard').mockResolvedValue(imageId);
  let stderr = '';
  try {
    const code = await main(['coding', 'template', '--kind', 'feature', '--lang', 'en'], {
      root: f.root, env: { ...f.options.env, NO_COLOR: '1' }, configureCodingTemplate, stdin: { isTTY: true, setRawMode() {} },
      stdout: { isTTY: true, write() {} }, stderr: { write(value) { stderr += value; } },
    });
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: expect.stringContaining('image'),
      options: [expect.objectContaining({ id: imageId }), expect.objectContaining({ id: otherImage })] }), expect.anything());
    expect(configureCodingTemplate).toHaveBeenCalledExactlyOnceWith(f.root,
      { provider: 'codex', kind: 'feature', image: imageId, apply: false }, expect.anything());
    expect(code).toBe(78);
    expect(stderr).toContain('[CODING_TEMPLATE_TOOLCHAIN_REQUIRED]');
    expect(stderr).toContain('No single approved CLI version and instruction setting matches this provider and image.');
    expect(await readFile(f.path, 'utf8')).toBe(before);
    expect(f.auditCount()).toBe(audits);
  } finally { ask.mockRestore(); }
});

// C1 (owner 2026-10-23 Q2): own describe so the main block stays within the function size limit.
describe.skipIf(process.platform === 'win32')('coding template discovery selection', () => {
  it('keeps the admitted discovery mode by default and takes an explicit --discovery as a new template content id (C1)', async () => {
    const f = await setup();
    const kept = await configureNativeCodingTemplate(f.root, request, f.options, person);
    expect(kept.profile.parameters).toMatchObject({ invocation: { discovery: { mode: 'repository' } } });
    const hidden = await configureNativeCodingTemplate(f.root, { ...request, discovery: 'disabled' }, f.options, person);
    expect(hidden.profile.parameters).toMatchObject({ invocation: { discovery: { mode: 'disabled' } } });
    expect(hidden.profile.id).not.toBe(kept.profile.id);
    await expect(configureNativeCodingTemplate(f.root, { ...request, discovery: 'off' }, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_INPUT_INVALID' });
    let output = '', error = '';
    const context = { root: f.root, env: f.options.env, configureCodingTemplate: (root: string, input: unknown, options: object) => configureNativeCodingTemplate(root, input, options, person),
      stdout: { write: (chunk: string) => { output += chunk; return true; } }, stderr: { write: (chunk: string) => { error += chunk; return true; } } };
    for (const [locale, said] of [['en', 'Repository instructions: hidden from the worker'], ['tr', 'Repo talimatları: işçiden gizli']] as const) {
      output = ''; expect(await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--discovery', 'disabled', '--preview', '--lang', locale], context), error).toBe(0);
      expect(output).toContain(said);
    }
    output = ''; expect(await main(['coding', 'template', '--provider', 'codex', '--kind', 'feature', '--preview', '--lang', 'en'], context), error).toBe(0);
    expect(output).toContain('Repository instructions: read by the worker');
  });
});

// A task kind of the installation's own joins a work class only by a person's yes on a card that shows it; without one its deliveries always ask, and the card says so.
describe.skipIf(process.platform === 'win32')('work class of a coding kind', () => {
  const kind = 'codex-coding', own = { provider: 'codex', kind, apply: true };
  const saved = async (f: Awaited<ReturnType<typeof setup>>) => JSON.parse(await readFile(f.path, 'utf8')).admission.registry;
  async function cli(f: Awaited<ReturnType<typeof setup>>, args: readonly string[], answer: 'apply' | 'no' = 'apply', env: Record<string, string> = {}, locale = 'en') {
    const ask = vi.spyOn(await import('#surfaces/core/cli-human/index.js'), 'askCliCard').mockResolvedValue(answer);
    let output = '', error = '';
    try {
      const status = await main(['coding', 'template', ...args, '--lang', locale], { root: f.root, env: { ...f.options.env, NO_COLOR: '1', ...env }, stdin: { isTTY: true, setRawMode() {} } as never,
        stdout: { isTTY: true, columns: 200, write(chunk: string) { output += chunk; return true; } } as never, stderr: { write(chunk: string) { error += chunk; return true; } } as never,
        configureCodingTemplate: (root, input, options) => configureNativeCodingTemplate(root, input, options, person) });
      return { status, output, error, cards: ask.mock.calls.map(([card]) => card) };
    } finally { ask.mockRestore(); }
  }
  it('an old installation gets only the missing binding, once, after the card, even when the template no longer matches', async () => {
    const f = await setup(); await configureNativeCodingTemplate(f.root, own, f.options, person);
    await f.mutate(config => { config.execution.docker.memoryBytes *= 2; config.execution.adoption = { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000 } }; });
    const before = await saved(f), command = ['--kind', kind, '--work-class', 'feature'];
    expect((await inspectConfiguredPermitCoverage(f.root, f.options))!.kinds.find(row => row.kind === kind)).toMatchObject({ state: 'unbound' });
    const declined = await cli(f, [...command, '--apply'], 'no'); expect(declined.status).toBe(1); expect(await saved(f)).toEqual(before);
    const body = declined.cards[0]!.body!.join('\n'); expect(declined.cards).toHaveLength(1);
    for (const text of ['Work class: none → feature', 'small', 'not covered by the delivery permit']) expect(body).toContain(text);
    expect((await cli(f, command, 'no', {}, 'tr')).cards[0]!.body!.join('\n')).toContain('İş sınıfı: yok → feature');
    const applied = await cli(f, [...command, '--apply']); expect(applied.status, applied.error).toBe(0); expect(applied.cards).toHaveLength(1);
    const after = await saved(f), reach = await inspectConfiguredPermitCoverage(f.root, f.options); // the real reader doctor and config use
    expect(reach!.coding).toContain(kind); expect(reach!.kinds.find(row => row.kind === kind)).toEqual({ kind, classId: 'feature', state: 'outside' });
    expect(after.workClasses).toMatchObject({ schemaVersion: 2, classes: [], bindings: [{ kind, classId: 'feature' }] });
    expect({ ...after, revision: 0, workClasses: 0 }).toEqual({ ...before, revision: 0, workClasses: 0 }); expect(after.revision).not.toBe(before.revision);
    const bytes = await readFile(f.path, 'utf8'), audits = f.auditCount(), again = await cli(f, [...command, '--apply']);
    expect([again.status, again.cards.length]).toEqual([0, 0]); expect(await readFile(f.path, 'utf8')).toBe(bytes); expect(f.auditCount()).toBe(audits);
    // Another class is a decision of its own: the card names both, and other rows stay.
    const moved = await cli(f, ['--kind', kind, '--work-class', 'small', '--apply']);
    expect(moved.cards[0]!.options.find(row => row.id === 'apply')!.label).toMatch(/feature.*small/u); expect((await saved(f)).workClasses.bindings).toEqual([{ kind, classId: 'small' }]);
  });
  it('a new kind without a class says so and how to choose one; nothing assigns a class by itself', async () => {
    const f = await setup(), added = await cli(f, ['--provider', 'codex', '--kind', kind]);
    expect(added.status, added.error).toBe(0); expect(added.cards[0]!.body!.join('\n')).toContain(`deckent coding template --kind ${kind} --work-class feature`); expect((await saved(f)).workClasses).toBeUndefined();
    const g = await setup(), both = await cli(g, ['--provider', 'codex', '--kind', kind, '--work-class', 'feature']);
    expect(both.status, both.error).toBe(0); expect((await saved(g)).workClasses.bindings).toEqual([{ kind, classId: 'feature' }]); expect((await saved(g)).kinds.map((row: { kind: string }) => row.kind)).toContain(kind);
  });
  it('no card, no person, an unknown class, a changed proposal or a version 1 list writes nothing', async () => {
    const f = await setup(); await configureNativeCodingTemplate(f.root, own, f.options, person);
    const before = await readFile(f.path, 'utf8'), bind = { ...own, workClass: 'feature' };
    await expect(configureNativeCodingTemplate(f.root, bind, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
    const preview = await configureNativeCodingTemplate(f.root, { ...bind, apply: false }, f.options, person);
    await expect(configureNativeCodingTemplate(f.root, { ...bind, digest: preview.digest }, f.options, { witness: { attest: async () => false } })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    const agent = await cli(f, ['--kind', kind, '--provider', 'codex', '--work-class', 'feature', '--apply'], 'apply', { CLAUDECODE: '1' });
    expect(agent.status).not.toBe(0); expect(agent.error).toContain('AUTHORITY_WITNESS_REQUIRED'); expect(agent.cards).toEqual([]);
    await expect(configureNativeCodingTemplate(f.root, { ...bind, apply: false, workClass: 'unknown' }, f.options, person)).rejects.toMatchObject({ code: 'WORK_CLASS_NOT_REGISTERED' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
    const race = { ...person, beforeWrite: () => f.mutate(config => { config.language = 'tr'; }) };
    await expect(configureNativeCodingTemplate(f.root, { ...bind, digest: preview.digest }, f.options, race)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    // The permit setting is part of what the card said.
    await f.mutate(config => { config.execution.adoption = { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000, coveredClasses: 'small-and-feature' } }; });
    await expect(configureNativeCodingTemplate(f.root, { ...bind, digest: preview.digest }, f.options, person)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    const legacy = { schemaVersion: 1, revision: 'v1', classes: [{ id: 'feature', defaultEffort: 'high' }], bindings: [] };
    await f.mutate(config => { config.admission.registry.workClasses = legacy; });
    await expect(configureNativeCodingTemplate(f.root, { ...bind, apply: false }, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_LEGACY' });
    expect((await saved(f)).workClasses).toEqual(legacy);
  });
  it('the card and the write rest on one read: a setting changed before the preview is on the card, one changed under the card stops the write', async () => {
    const f = await setup(); await configureNativeCodingTemplate(f.root, own, f.options, person);
    const permit = (coveredClasses: string) => f.mutate(config => { config.execution.adoption = { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000, coveredClasses } }; });
    const race = async (step: 'preview' | 'card') => {
      const human = await import('#surfaces/core/cli-human/index.js'); let output = '';
      const ask = vi.spyOn(human, 'askCliCard').mockImplementation(async () => { if (step === 'card') await permit('small'); return 'apply'; });
      try {
        const status = await main(['coding', 'template', '--kind', kind, '--work-class', 'feature', '--apply', '--lang', 'en'], { root: f.root, env: { ...f.options.env, NO_COLOR: '1' }, stdin: { isTTY: true, setRawMode() {} } as never,
          stdout: { isTTY: true, columns: 200, write() { return true; } } as never, stderr: { write(chunk: string) { output += chunk; return true; } } as never,
          configureCodingTemplate: async (root, input, options) => { if (step === 'preview' && !(input as { apply: boolean }).apply) await permit('small-and-feature'); return configureNativeCodingTemplate(root, input, options, person); } });
        return { status, output, body: ask.mock.calls[0]![0].body!.join('\n') };
      } finally { ask.mockRestore(); }
    };
    await permit('small-and-feature');
    const stopped = await race('card'); expect(stopped.status).not.toBe(0); expect(stopped.output).toContain('CONFIG_CONCURRENT_REVISION_HOLD'); expect((await saved(f)).workClasses).toBeUndefined();
    const shown = await race('preview'); expect(shown.status, shown.output).toBe(0);
    expect(shown.body).toContain('a yes to a plan can also cover'); expect(shown.body).not.toContain('not covered by the delivery permit');
  });
  it('config set: a moved kind is written only after the same card; other work class changes, and everything off a terminal, stay as they were', async () => {
    const f = await setup(); await configureNativeCodingTemplate(f.root, own, f.options, person);
    await f.mutate(config => { config.execution.adoption = { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000 } }; });
    const list = (classId: string, revision = 'mine') => ({ schemaVersion: 2, revision, classes: [], bindings: [{ kind, classId }] });
    const app = (root: string, options: object) => createConfiguredConfigApplication(root, options as never, undefined, person.witness);
    const set = async (value: unknown, answer: () => Promise<string> | string = () => 'apply', env: Record<string, string> = {}, keyPath = 'admission.registry.workClasses', locale = 'en') => {
      const ask = vi.spyOn(await import('#surfaces/core/cli-human/index.js'), 'askCliCard').mockImplementation(async () => answer()); let error = '';
      try {
        const status = await main(['config', 'set', keyPath, JSON.stringify(value), '--scope', 's', '--lang', locale], { root: f.root, env: { ...f.options.env, NO_COLOR: '1', ...env }, stdin: { isTTY: true, setRawMode() {} } as never,
          stdout: { isTTY: true, columns: 200, write() { return true; } } as never, stderr: { write(chunk: string) { error += chunk; return true; } } as never, configApplication: app, resolveConfigPrincipal: resolveConfiguredConfigPrincipal } as never);
        return { status, error, cards: ask.mock.calls.map(([card]) => card) };
      } finally { ask.mockRestore(); }
    };
    const before = await readFile(f.path, 'utf8'), declined = await set(list('feature'), () => 'no');
    expect(declined.status).toBe(1); expect(declined.cards).toHaveLength(1); expect(await readFile(f.path, 'utf8')).toBe(before);
    for (const text of [kind, 'Work class: none → feature', 'not covered by the delivery permit', 'Registered work classes:']) expect(declined.cards[0]!.body!.join('\n')).toContain(text);
    const agent = await set(list('feature'), undefined, { CLAUDECODE: '1' }); expect(agent.cards).toEqual([]); expect(agent.status).not.toBe(0);
    expect(agent.error).toContain('AUTHORITY_WITNESS_REQUIRED'); expect(agent.error.replace(/\s+/gu, ' ')).toContain('deckent coding template --kind <kind> --work-class <class>');
    // The setting changes while the card is open: nothing is written.
    const raced = await set(list('feature'), async () => { await f.mutate(config => { config.execution.adoption.workPermit.coveredClasses = 'small-and-feature'; }); return 'apply'; });
    expect(raced.status).not.toBe(0); expect(raced.error).toContain('CONFIG_CONCURRENT_REVISION_HOLD'); expect((await saved(f)).workClasses).toBeUndefined();
    const applied = await set(list('feature')); expect(applied.status, applied.error).toBe(0); expect(applied.cards[0]!.body!.join('\n')).toContain('a yes to a plan can also cover'); expect((await saved(f)).workClasses).toEqual(list('feature'));
    const same = await set(list('feature', 'renamed')); expect([same.status, same.cards.length]).toEqual([0, 0]);
    // The whole registry is the same decision, also when the class goes away; other writers of the shared path are refused without the yes.
    const { workClasses: _gone, ...bare } = await saved(f); void _gone;
    const removed = await set(bare, () => 'no', {}, 'admission.registry', 'tr'); expect(removed.cards[0]!.body!.join('\n')).toContain('İş sınıfı: feature → yok');
    const principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options), write = { keyPath: 'admission.registry.workClasses', value: list('small'), principal, scopeId: 's', commandId: 'direct' };
    for (const go of [() => app(f.root, f.options).submit('set', write), () => app(f.root, f.options).set(write), () => app(f.root, f.options).unset({ ...write, value: undefined }),
      () => app(f.root, f.options).setAll({ principal, scopeId: 's' }, [write])]) await expect(go()).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
    expect((await saved(f)).workClasses).toEqual(list('feature', 'renamed'));
  });
  it('doctor and config set read a kind that matches a known secret already masked, in the suggested command too', async () => {
    const f = await setup(), secret = 'fictitious-opaque-value'; await configureNativeCodingTemplate(f.root, { ...own, kind: secret }, f.options, person);
    await f.mutate(config => { config.execution.adoption = { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000 } }; delete config.service?.identity; });
    await mkdir(join(f.root, 'global'), { recursive: true }); await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:KIND_TEST' } } })); clearConfigCache();
    const args = ['--kind', secret, '--work-class', 'feature'], env = { KIND_TEST: secret };
    const card = await cli(f, args, 'no', env), json = await cli(f, [...args, '--preview', '--json'], 'no', env);
    expect.soft(card.cards[0]?.body?.join('\n'), card.error).toContain('‹secret:KIND_TEST›');
    expect.soft(JSON.stringify(card.cards)).not.toContain(secret);
    expect.soft(JSON.parse(json.output), json.error).toMatchObject({ kind: { kind: '‹secret:KIND_TEST›' } });
    expect.soft(json.output).not.toContain(secret);
    const coverage = (await inspectConfiguredPermitCoverage(f.root, { ...f.options, secretResolver: async () => secret }))!;
    const rows = permitCoverageRows(coverage, 'en'), next = rows.find(row => row.id === 'unbound')!.next!;
    expect(next).toContain('deckent coding template --kind'); expect(JSON.stringify([coverage, rows])).not.toContain(secret);
  });
  describe('narrow review of the shared write path', () => {
    const list = (rows: readonly object[]) => ({ schemaVersion: 2, revision: 'mine', classes: [], bindings: rows });
    const bound = async (workClasses: unknown) => { const f = await setup(); await configureNativeCodingTemplate(f.root, own, f.options, person); await f.mutate(config => { config.admission.registry.workClasses = workClasses; });
      const app = createConfiguredConfigApplication(f.root, f.options, undefined, person.witness), principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options);
      return { ...f, app, write: (keyPath: string, value: unknown, commandId: string) => ({ keyPath, value, principal, scopeId: 's', commandId }) }; };
    it('a class list that no longer resolves blocks no unrelated key, and removing it works after the card', async () => {
      const f = await bound(list([{ kind: 'coding', classId: 'small' }])); // without the override Core needs, this list does not merge
      expect((await f.app.submit('set', f.write('language', 'tr', 'language'))).status).toBe('applied');
      const gone = f.write('admission.registry.workClasses', undefined, 'gone'), review = await f.app.classReview('unset', gone);
      expect(review!.changes).toContainEqual({ kind: 'coding', classId: 'feature', previousClassId: null }); // Core's own classes apply again
      await expect(f.app.submit('unset', gone)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
      expect((await f.app.submit('unset', { ...gone, classReview: review!.digest })).status).toBe('applied'); expect((await saved(f)).workClasses).toBeUndefined();
    });
    it('a yes whose change somebody else already wrote is a conflict, not a write of the old document', async () => {
      const f = await bound(undefined), before = await saved(f), command = f.write('admission.registry', { ...before, workClasses: list([{ kind, classId: 'feature' }]) }, 'whole');
      const review = (await f.app.classReview('set', command))!;
      await f.mutate(config => { config.admission.registry.workClasses = list([{ kind, classId: 'feature' }]); config.admission.registry.kinds.push({ ...config.admission.registry.kinds[0], kind: 'added-meanwhile' }); });
      await expect(f.app.submit('set', { ...command, classReview: review.digest })).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
      expect((await saved(f)).kinds.map((row: { kind: string }) => row.kind)).toContain('added-meanwhile');
    });
    it('a binding of a partial global layer that this project hides needs the card, which names the projects that inherit it', async () => {
      const f = await bound(list([{ kind, classId: 'feature' }])), path = join(f.root, 'global/config.json'); await mkdir(join(f.root, 'global'), { recursive: true });
      await writeFile(path, JSON.stringify({ admission: { registry: { workClasses: { bindings: [{ kind, classId: 'feature' }] } } } })); clearConfigCache();
      const command = { ...f.write('admission.registry.workClasses', { bindings: [{ kind, classId: 'small' }] }, 'global'), layer: 'global' as const };
      await expect(f.app.submit('set', command)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
      const review = (await f.app.classReview('set', command))!; expect(review.changes).toEqual([{ kind, classId: 'small', previousClassId: 'feature', inherited: true }]);
      expect(classReviewLines(review, 'en', undefined).join('\n')).toContain('projects that inherit this layer'); expect(classReviewLines(review, 'tr', undefined).join('\n')).toContain('bu katmanı devralan projeler');
      expect((await f.app.submit('set', { ...command, classReview: review.digest })).status).toBe('applied');
    });
    const globally = async (f: { root: string }, workClasses: object) => { await mkdir(join(f.root, 'global'), { recursive: true });
      await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ admission: { registry: { workClasses } } })); clearConfigCache(); };
    it.each([['inherits', undefined], ['hides', [{ kind, classId: 'feature' }]]] as const)('a global binding to a class only the project defines opens the card when the project %s it', async (_name, bindings) => {
      const { candidatePolicyId: _policy, ...small } = CORE_WORK_CLASSES.classes.find(row => row.id === 'small') as { candidatePolicyId?: string }; void _policy;
      const f = await bound({ schemaVersion: 2, revision: 'mine', classes: [{ ...small, id: 'local' }], ...(bindings ? { bindings } : {}) }), whole = (classId: string) => list([{ kind, classId }]);
      await globally(f, whole('feature'));
      const command = { ...f.write('admission.registry.workClasses', whole('local'), 'global'), layer: 'global' as const }, review = (await f.app.classReview('set', command))!;
      expect(review.changes).toEqual([{ kind, classId: 'local', previousClassId: 'feature', ...(bindings ? { inherited: true } : {}) }]);
      expect(classReviewLines(review, 'en', undefined).join('\n')).toContain("can differ with that project's own settings"); expect(classReviewLines(review, 'tr', undefined).join('\n')).toContain('kendi ayarına göre değişebilir');
      await expect(f.app.submit('set', command)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
      expect((await f.app.submit('set', { ...command, classReview: review.digest })).status).toBe('applied');
    });
    it("taking a binding out of a partial global layer shows Core's binding that comes back", async () => {
      const f = await bound(list([{ kind, classId: 'feature' }])); await globally(f, { bindings: [{ kind: 'coding', classId: 'design', override: { previousClassId: 'feature' } }] });
      const command = { ...f.write('admission.registry.workClasses', { bindings: [] }, 'global'), layer: 'global' as const }, review = (await f.app.classReview('set', command))!;
      expect(review.changes).toEqual([{ kind: 'coding', classId: 'feature', previousClassId: 'design', inherited: true }]);
      expect((await f.app.submit('set', { ...command, classReview: review.digest })).status).toBe('applied');
    });
  });
});
