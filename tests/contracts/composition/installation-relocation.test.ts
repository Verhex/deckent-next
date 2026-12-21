import { execFile } from 'node:child_process';
import { cp, chmod, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os, { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as engine from '#engine/index.js';
import * as platform from '#platform/index.js';
import { installationRegistrationSchema, type ReadableInstallationRegistration } from '#domain/index.js';
import { plainMacosRebinding } from '#composition/core/scoped-request/index.js';
import { FileInstallationIdentityStore, FileProjectIdentityStore, readLocalOsIdentity, readScopeCompanies } from '#adapters/index.js';
import { clearConfigCache, loadConfig, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { loadConfiguredInstallationIdentity, loadConfiguredProjectIdentity, loadConfiguredPeerScopeContext,
  resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { main as composedMain } from '#composition/core/cli/index.js';
import { main as mcpMain } from '#composition/core/mcp/index.js';
import { applyPolicyTemplateInstallation, applySuppliedInstallation } from '#composition/core/installation/index.js';
import { main } from '#surfaces/index.js';
import { installationBindingNotRunReason } from '../support/binding-capability.js';
const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
const bindingNotRun = await installationBindingNotRunReason();

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
beforeEach(context => { if (process.platform !== 'linux') context.skip('Linux machine binding required; unsupported capability has a separate adapter test'); else if (bindingNotRun) context.skip(bindingNotRun); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-relocated-')); roots.push(root);
  const original = join(root, 'original'), project = join(root, 'copy'); await mkdir(original);
  const env = { DECKENT_GLOBAL_HOME: join(root, 'global'), HOME: join(root, 'home') }, options = { env };
  const identity = await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: original })).loadOrCreate(),
    projectIdentity = await new FileProjectIdentityStore(original).loadOrCreate();
  const actor = readLocalOsIdentity();
  await writeFile(join(original, '.deckent/policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'p', restrictions: [],
    grants: [{ id: 'g', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals: [{ issuer: actor.issuer, subject: actor.subject }],
      resource: { kind: 'scope', ids: 'all' } }] }), { mode: 0o600 });
  await cp(original, project, { recursive: true });
  const path = join(project, '.deckent/installation-identity/identity.json');
  const output: string[] = [], sink = { write: (value: string) => { output.push(value); } };
  const context = { root: project, env, stdout: sink, stderr: sink, loadInstallationIdentity: loadConfiguredInstallationIdentity,
    loadProjectIdentity: loadConfiguredProjectIdentity, resolveInstallationIdentity: resolveConfiguredInstallationIdentity };
  return { root, original, project, options, identity, projectIdentity, path, output, context };
}

/** The compiled CLI in `project` with exactly `env` (no inherited HOME or global config). */
const compiledCli = (project: string, env: Record<string, string>, args: string[]) => new Promise<{ code: number; output: string }>(done => execFile(process.execPath,
  [resolve('dist/composition/core/cli/internal/entry.js'), ...args], { cwd: project, env: { ...env, PATH: process.env.PATH ?? '/usr/bin:/bin' } },
  (error, stdout, stderr) => done({ code: typeof error?.code === 'number' ? error.code : 0, output: `${stdout}${stderr}` })));
/** A custom installation identity resource and a real policy-template transaction that died after its pending journal entry,
 * before any target and before the default identity (Astra 2363: the crash/retry window). */
async function pendingPolicyFixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-pending-policy-')); roots.push(root);
  const project = join(root, 'project'), env = { DECKENT_GLOBAL_HOME: join(root, 'global'), HOME: join(root, 'home') };
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { resources: { installationIdentity: 'custom-identity' } } }), { mode: 0o600 });
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const layout = (await loadConfig(project, { env, heal: false })).productLayout;
  await new FileInstallationIdentityStore(layout).loadOrCreate(); clearConfigCache();
  const publish = vi.spyOn(adapters, 'publishInstallationFile').mockRejectedValueOnce(new Error('SIMULATED_CRASH'));
  await expect(applyPolicyTemplateInstallation(project, 's')).rejects.toBeDefined(); publish.mockRestore(); clearConfigCache();
  const journal = join(project, '.deckent/installation/journal.json');
  expect(JSON.parse(await readFile(journal, 'utf8'))).toMatchObject({ phase: 'pending', blockers: ['POLICY_TEMPLATE_NOT_APPLIED'] });
  const entries = await readdir(join(project, '.deckent'), { recursive: true });
  expect(entries).not.toContain('policy.json'); expect(entries).not.toContain('installation-identity');
  return { project, env, layout, journal };
}

describe('relocation producer to actual CLI surface', () => {
  it('runs the explicit v3 recovery separately from the restricted restore port and preserves the original UUID for keep', async () => {
    vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available',
      identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '033b6aacc3f1ba86' } });
    const f = await fixture(), originalPath = join(f.original, '.deckent/installation-identity/identity.json');
    const { cli } = await loadConfig(f.project, { ...f.options, heal: false });
    for (const key of [...cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
    await mkdir(join(f.root, 'global'), { mode: 0o500 });
    const original = await readFile(originalPath), copied = await readFile(f.path);
    expect(JSON.parse(original.toString()).binding.schemaVersion).toBe(3);
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(false);
    await expect(resolveConfiguredInstallationIdentity(f.project, 'keep', f.options)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
    expect(await readFile(f.path)).toEqual(copied);
    const keepPath = join(f.root, 'move');
    await rename(f.original, keepPath);
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    await expect(resolveConfiguredInstallationIdentity(keepPath, 'keep', f.options)).resolves.toMatchObject({
      installationId: f.identity.installationId, previousInstallationId: f.identity.installationId, class: 'moved',
    });
    const kept = await readFile(join(keepPath, '.deckent/installation-identity/identity.json'));
    await expect(resolveConfiguredInstallationIdentity(keepPath, 'new', f.options)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RESOLUTION_INVALID' });
    const next = await resolveConfiguredInstallationIdentity(f.project, 'new', f.options);
    expect(next.previousInstallationId).toBe(f.identity.installationId);
    expect(next.installationId).not.toBe(f.identity.installationId);
    expect(await readFile(join(keepPath, '.deckent/installation-identity/identity.json'))).toEqual(kept);
  });
  it.each(['en', 'tr'])('stops commands and offers two explicit choices, without mutation (%s)', async lang => {
    const f = await fixture(), bytes = await readFile(f.path, 'utf8'), startRuntimeService = vi.fn();
    expect(await main(['runtime', 'serve', '--lang', lang], { ...f.context, startRuntimeService })).toBe(78);
    expect(startRuntimeService).not.toHaveBeenCalled();
    expect(f.output.join('')).toContain('INSTALLATION_IDENTITY_RELOCATED');
    expect(f.output.join('')).toContain('deckent init identity --keep'); expect(f.output.join('')).toContain('deckent init identity --new');
    expect(f.output.join('')).toContain(lang === 'en' ? 'If the original installation is still in use' : 'Asıl kurulum hâlâ kullanılıyorsa'); // BeUser S-06: a copy is never kept silently
    expect(await readFile(f.path, 'utf8')).toBe(bytes); f.output.length = 0;
    expect(await main(['init', 'identity', '--lang', lang], f.context)).toBe(78);
    expect(await readFile(f.path, 'utf8')).toBe(bytes); f.output.length = 0;
    expect(await main(['init', 'identity', '--keep', '--new'], f.context)).toBe(2);
    expect(await readFile(f.path, 'utf8')).toBe(bytes); f.output.length = 0;
    expect(await main(['init', 'identity', '--help', '--lang', lang], f.context)).toBe(0);
    expect(f.output.join('')).toContain('--keep'); expect(f.output.join('')).toContain('--new');
    expect(await readFile(f.path, 'utf8')).toBe(bytes);
  });
  it.each(['en', 'tr'])('keeps or replaces the installation identity while preserving project bytes (%s)', async lang => {
    vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(false);
    for (const choice of ['keep', 'new'] as const) {
      const f = await fixture(), projectPath = join(f.project, '.deckent/project-identity/identity.json');
      const projectBytes = await readFile(projectPath, 'utf8'), policyPath = join(f.project, '.deckent/policy.json');
      const context = { ...f.context, env: { ...f.context.env, AI_AGENT: '1' } };
      if (choice === 'keep') {
        const paths = [f.path, policyPath, projectPath], before = await Promise.all(paths.map(path => readFile(path)));
        expect(await main(['init', 'identity', '--keep', '--json', '--lang', lang], context)).toBe(78);
        expect(JSON.parse(f.output.join(''))).toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED', message: lang === 'en'
          ? 'This installation was moved or copied. Accepting it needs the person at a terminal, or the explicit rebinding rule in the policy file (closed by default). In this folder, run `deckent init identity --keep` yourself at a terminal, or `deckent init identity --new` if this is a copy and the original is still in use.'
          : 'Bu kurulum taşındı veya kopyalandı. Kabul etmek için terminal başındaki kişi veya politika dosyasında açık yeniden bağlama kuralı gerekir (varsayılan olarak kapalı). Bu klasörde terminal başında `deckent init identity --keep` komutunu siz çalıştırın; bu bir kopyaysa ve asıl kurulum hâlâ kullanılıyorsa `deckent init identity --new` çalıştırın.' });
        expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(before);
        await expect(stat(productResourcePath(resolveProductLayout({ projectRoot: f.project }), 'ledger'))).rejects.toMatchObject({ code: 'ENOENT' });
        const policy = JSON.parse(await readFile(policyPath, 'utf8')), { issuer, subject } = readLocalOsIdentity();
        policy.grants.push({ id: 'explicit-rebind', effect: 'allow', actions: ['rebind'], scopes: 'all', principals: [{ issuer, subject }],
          resource: { kind: 'installation', ids: ['moved'] } });
        await writeFile(policyPath, JSON.stringify(policy)); f.output.length = 0;
      }
      const policyBytes = await readFile(policyPath);
      expect(await main(['init', 'identity', `--${choice}`, '--lang', lang], context)).toBe(0);
      if (choice === 'keep') expect(f.output.join('')).toContain(lang === 'en'
        ? 'Basis: explicit rebinding rule in the policy file.' : 'Dayanak: politika dosyasında açık yeniden bağlama kuralı.');
      expect(f.output.join('')).toContain(lang === 'en' ? 'The rebinding audit record is incomplete' : 'Yeniden bağlama kaydı eksik');
      expect(await readFile(policyPath)).toEqual(policyBytes);
      const observed = await loadConfiguredInstallationIdentity(f.project, f.options);
      expect(observed.status).toBe('available'); if (observed.status !== 'available') throw new Error('IDENTITY_NOT_CREATED');
      const identity = observed.value;
      expect(f.output.join('')).toContain(f.identity.installationId); expect(f.output.join('')).toContain(identity.installationId);
      expect(f.output.join('')).toContain(lang === 'en' ? 'Previous installationId' : 'Önceki installationId');
      if (choice === 'keep') expect(identity).toEqual(f.identity); else expect(identity.installationId).not.toBe(f.identity.installationId);
      expect(await readFile(projectPath, 'utf8')).toBe(projectBytes);
      expect(await loadConfiguredProjectIdentity(f.project, f.options)).toEqual({ status: 'available', value: f.projectIdentity });
      const record = JSON.parse(await readFile(f.path, 'utf8'));
      expect(record.lastResolution).toMatchObject({ choice, previousInstallationId: f.identity.installationId, installationId: identity.installationId,
        principal: { issuer: readLocalOsIdentity().issuer, subject: readLocalOsIdentity().subject } });
      expect(Object.keys(record.lastResolution.principal).sort()).toEqual(['issuer', 'subject']);
      f.output.length = 0;
      expect(await main(['terminal', 'status', '--json'], f.context)).toBe(0);
      expect(JSON.parse(f.output.join(''))).toMatchObject({ installationId: identity.installationId, projectId: f.projectIdentity.projectId });
      await expect(stat(productResourcePath(resolveProductLayout({ projectRoot: f.project }), 'ledger'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
  it('wires real CLI recovery to persistence and returns previous/current IDs in JSON', async () => {
    const f = await fixture(); vi.spyOn(process, 'cwd').mockReturnValue(f.project);
    for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { f.output.push(String(chunk)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { f.output.push(String(chunk)); return true; });
    expect(await composedMain(['terminal', 'status', '--json'])).toBe(78);
    expect(JSON.parse(f.output.join('')).code).toBe('INSTALLATION_IDENTITY_RELOCATED'); f.output.length = 0;
    // init owns its identity check (catalog `installation: 'owned'`): the dispatcher does not gate it, the command still refuses typed and writes nothing.
    const owned = [f.path, join(f.project, '.deckent/policy.json')], before = await Promise.all(owned.map(path => readFile(path)));
    expect(await composedMain(['init', 'policy', '--scope', 's', '--apply', '--json'])).toBe(78);
    expect(JSON.parse(f.output.join('')).code).toBe('INSTALLATION_IDENTITY_RELOCATED'); f.output.length = 0;
    expect(await Promise.all(owned.map(path => readFile(path)))).toEqual(before);
    await expect(stat(join(f.project, '.deckent/installation'))).rejects.toMatchObject({ code: 'ENOENT' });
    // An installation-independent command answers without reading the installation.
    expect(await composedMain(['policy', 'vocabulary', '--json'])).toBe(0);
    expect(JSON.parse(f.output.join(''))).toHaveProperty('resources'); f.output.length = 0;
    expect(await composedMain(['policy', '--json', 'vocabulary'])).toBe(0); // flag before the action: same contract as the parser's positionals
    expect(JSON.parse(f.output.join(''))).toHaveProperty('resources'); f.output.length = 0;
    expect(await composedMain(['policy', '--lang', 'tr', 'vocabulary', '--json'])).toBe(0); // an option value is not a positional (kernel parser)
    expect(JSON.parse(f.output.join(''))).toHaveProperty('resources'); f.output.length = 0;
    vi.stubEnv('AI_AGENT', '1'); // --new stays open even for an explicitly marked, non-TTY caller without a rule.
    const projectPath = join(f.project, '.deckent/project-identity/identity.json'), projectBytes = await readFile(projectPath);
    expect(await composedMain(['init', 'identity', '--new', '--json'])).toBe(0);
    const result = JSON.parse(f.output.join(''));
    expect(result.auditIncomplete).toBe(true); expect(result.schemaVersion).toBe(1); expect(result.previousInstallationId).toBe(f.identity.installationId);
    expect(await loadConfiguredInstallationIdentity(f.project, f.options)).toMatchObject({ status: 'available', value: { installationId: result.installationId } });
    expect(result.installationId).not.toBe(result.previousInstallationId);
    expect(result).not.toHaveProperty('binding');
    expect(result.principal).toEqual({ issuer: readLocalOsIdentity().issuer, subject: readLocalOsIdentity().subject });
    expect(await readFile(owned[1]!)).toEqual(before[1]); expect(await readFile(projectPath)).toEqual(projectBytes);
    await expect(stat(productResourcePath(resolveProductLayout({ projectRoot: f.project }), 'ledger'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('does not pin a scope in a copied ledger or change ledger/policy/project bytes when selecting new', async () => {
    const f = await fixture(), opened = await openConfiguredAttemptStore(f.original, f.options); opened.store.close();
    await cp(join(f.original, '.deckent/state'), join(f.project, '.deckent/state'), { recursive: true });
    const ledger = productResourcePath(resolveProductLayout({ projectRoot: f.project }), 'ledger');
    const paths = [ledger, join(f.project, '.deckent/policy.json'), join(f.project, '.deckent/project-identity/identity.json')];
    const bytes = await Promise.all(paths.map(path => readFile(path)));
    expect(readScopeCompanies(ledger, 1000, ['s']).size).toBe(0);
    const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const };
    await expect(loadConfiguredPeerScopeContext(f.project, 's', f.options, peer, 'write')).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    expect(readScopeCompanies(ledger, 1000, ['s']).size).toBe(0);
    await resolveConfiguredInstallationIdentity(f.project, 'new', f.options);
    expect(await Promise.all(paths.map(path => readFile(path)))).toEqual(bytes);
    expect(readScopeCompanies(ledger, 1000, ['s']).size).toBe(0);
  });
  it('owned init mutations check the configured (custom resource) installation identity before any effect (Astra 2361 P1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-relocated-custom-')); roots.push(root);
    const original = join(root, 'original'), project = join(root, 'copy'), env = { DECKENT_GLOBAL_HOME: join(root, 'global'), HOME: join(root, 'home') };
    await mkdir(join(original, '.deckent'), { recursive: true, mode: 0o700 });
    await writeFile(join(original, '.deckent/config.json'), JSON.stringify({ layout: { resources: { installationIdentity: 'custom-identity' } } }), { mode: 0o600 });
    const layout = (await loadConfig(original, { env, heal: false })).productLayout;
    await new FileInstallationIdentityStore(layout).loadOrCreate(); clearConfigCache();
    await cp(original, project, { recursive: true });
    const snapshot = async () => { const entries = (await readdir(join(project, '.deckent'), { recursive: true })).sort();
      return { entries, bytes: await Promise.all(['config.json', 'custom-identity/identity.json'].map(name => readFile(join(project, '.deckent', name)))) }; };
    const before = await snapshot();
    expect(before.entries).not.toContain('installation-identity'); expect(before.entries).not.toContain('installation');
    const cli = (args: string[]) => new Promise<{ code: number; output: string }>(done => execFile(process.execPath,
      [resolve('dist/composition/core/cli/internal/entry.js'), ...args], { cwd: project, env: { ...env, PATH: process.env.PATH ?? '/usr/bin:/bin' } },
      (error, stdout, stderr) => done({ code: typeof error?.code === 'number' ? error.code : 0, output: `${stdout}${stderr}` })));
    for (const args of [['init', 'policy', '--scope', 's', '--apply', '--json'],
      ['init', 'resume', '--docker-executable', '/usr/bin/docker', '--proposal', 'a'.repeat(64), '--accept-custom', '--json']]) {
      const result = await cli(args);
      expect(result.code).toBe(78); expect(JSON.parse(result.output).code).toBe('INSTALLATION_IDENTITY_RELOCATED');
      expect(await snapshot()).toEqual(before);
    }
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await expect(applySuppliedInstallation(project, {}, { allowShutdown: false, dockerExecutable: '/usr/bin/docker', proposalDigest: 'a'.repeat(64),
      acceptCustom: true })).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    expect(await snapshot()).toEqual(before);
  });
  it('a pending policy journal restored at the same path with new inodes is refused before any effect (Astra 2363 P1)', async () => {
    const f = await pendingPolicyFixture();
    await rename(f.project, `${f.project}.old`); await cp(`${f.project}.old`, f.project, { recursive: true }); clearConfigCache();
    // Precondition: the custom identity's binding (canonical root + device/inode) no longer matches, so the case is not vacuous.
    await expect(new FileInstallationIdentityStore(f.layout).read()).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    const snapshot = async () => ({ entries: (await readdir(join(f.project, '.deckent'), { recursive: true })).sort(),
      bytes: await Promise.all(['config.json', 'custom-identity/identity.json', 'installation/journal.json'].map(name => readFile(join(f.project, '.deckent', name)))) });
    const before = await snapshot();
    for (const args of [['init', 'policy', '--scope', 's', '--apply', '--json'],
      ['init', 'resume', '--docker-executable', '/usr/bin/docker', '--proposal', 'a'.repeat(64), '--accept-custom', '--json']]) {
      const result = await compiledCli(f.project, f.env, args);
      expect(result.code).toBe(78); expect(JSON.parse(result.output).code).toBe('INSTALLATION_IDENTITY_RELOCATED');
      expect(await snapshot()).toEqual(before);
    }
    expect(before.entries).not.toContain('policy.json'); expect(before.entries).not.toContain('bindings.json'); expect(before.entries).not.toContain('installation-identity');
  });
  it('an unmoved pending policy journal still recovers through the compiled CLI (Astra 2363 control)', async () => {
    const f = await pendingPolicyFixture(), identity = await readFile(join(f.project, '.deckent/custom-identity/identity.json'));
    const result = await compiledCli(f.project, f.env, ['init', 'policy', '--scope', 's', '--apply', '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(await readFile(f.journal, 'utf8'))).toMatchObject({ phase: 'committed', blockers: [] });
    await expect(stat(join(f.project, '.deckent/policy.json'))).resolves.toBeDefined();
    expect(await readFile(join(f.project, '.deckent/custom-identity/identity.json'))).toEqual(identity);
    await expect(stat(join(f.project, '.deckent/installation-identity'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('refuses direct service, MCP and peer admissions before ledger/transport startup', async () => {
    const f = await fixture(), before = await readFile(f.path, 'utf8');
    await expect(startConfiguredRuntimeService(f.project, {}, f.options)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
    await expect(mcpMain(f.project)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const };
    await expect(loadConfiguredPeerScopeContext(f.project, 's', f.options, peer, 'write')).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
    await expect(stat(productResourcePath(resolveProductLayout({ projectRoot: f.project }), 'ledger'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

function expectMoveRefusal({ code, params, message }: { code: string; params: unknown; message: string },
  lang: string, installationId: string, dataRoot: string | null, machineDigest: string) {
  expect(code).toBe('INSTALLATION_MOVE_PERMISSION_REQUIRED');
  const missing = dataRoot === null;
  expect(params).toEqual(missing ? { installationId, permission: 'missing' } : { installationId, dataRoot });
  const detail = missing ? (lang === 'en' ? 'No move permission file' : 'Taşıma izni dosyası bulunamadı') : `\`${dataRoot}\``;
  for (const part of [detail, 'deckent init identity --keep', lang === 'en' ? 'without automation' : 'otomasyon olmadan',
    lang === 'en' ? 'original installation is no longer in use' : 'özgün kurulum artık kullanılmıyorsa'])
    expect(message).toContain(part);
  if (missing) expect(message).not.toContain('.deckent-rebind');
  else {
    expect(message).toContain(`~/.deckent-rebind/${installationId}.json`);
    expect(message).toContain(lang === 'en' ? 'data folder' : 'veri klasörü');
    expect(message).toContain(lang === 'en' ? 'default layout' : 'varsayılan düzende');
    expect(message).toContain(lang === 'en' ? 'Confirm the target project folder' : 'Hedef proje klasörünü doğrulayın');
    expect(message).not.toContain(`\`${dirname(dataRoot)}\``);
  }
  expect(message).not.toContain(machineDigest);
}

async function protectedMove() {
  const f = await fixture(), actor = readLocalOsIdentity(), principal = { issuer: actor.issuer, subject: actor.subject };
  const rule = { id: 'move', effect: 'allow', actions: ['rebind'], scopes: 'all', principals: [principal], resource: { kind: 'installation', ids: ['moved'] } };
  const policy = { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [rule] };
  const policyPath = join(f.project, '.deckent/policy.json');
  await writeFile(policyPath, JSON.stringify(policy));
  const record = JSON.parse(await readFile(f.path, 'utf8')), installationId = record.installationId;
  const controlPath = join(dirname(f.path), 'relocation-control.json');
  const control = JSON.stringify({ schemaVersion: 1, installationId, generation: 3, source: record.binding,
    keep: { required: true, reference: 'transfer-3' }, new: { required: true, reference: 'person-3', verification: 'person', policyRevision: 'p1' } });
  await writeFile(controlPath, control, { mode: 0o600 });
  const target = await adapters.localInstallationBindingSource(resolveProductLayout({ projectRoot: f.project })).capture();
  if ('status' in target || target.strength !== 'machine') throw new Error('Machine capture required');
  const home = join(f.root, 'account'), directory = join(home, '.deckent-rebind'), proof = join(directory, installationId + '.json');
  const info = os.userInfo();
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...info, homedir: home });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const permit = { schemaVersion: 1, installationId, generation: 3, source: record.binding, target, principal, operation: 'keep/moved',
    reference: 'transfer-3', ruleId: 'move', policyRevision: 'p1', validFrom: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z', revoked: false };
  await writeFile(proof, JSON.stringify(permit), { mode: 0o600 });
  const ai = { env: { ...f.options.env, AI_AGENT: '1' } };
  const copy = join(f.root, 'second'), path = join(copy, '.deckent/installation-identity/identity.json');
  await cp(f.project, copy, { recursive: true });
  const keep = (root = f.project) => resolveConfiguredInstallationIdentity(root, 'keep', ai);
  const unchanged = async (file: string, code: string) => {
    const before = await readFile(file);
    await expect(keep(file === path ? copy : f.project)).rejects.toMatchObject({ code });
    expect(await readFile(file)).toEqual(before);
  };
  const invalid = 'INSTALLATION_RELOCATION_CONTROL_INVALID', refused = 'INSTALLATION_MOVE_PERMISSION_REQUIRED';
  // A writer interrupted before publishing the anchor cannot be mistaken for an old installation.
  const outcomes = await Promise.all([f.project, copy].map(root => keep(root).then(r => r.basis, e => e.code)));
  expect.soft(outcomes).toEqual([invalid, invalid]);
  const marked = JSON.stringify({ ...record, relocationControlSha256: createHash('sha256').update(control).digest('hex') });
  for (const file of [path, f.path]) await writeFile(file, marked);
  await unchanged(path, refused);
  await expect(resolveConfiguredInstallationIdentity(copy, 'new', ai)).rejects.toMatchObject({ code: 'INSTALLATION_RELOCATION_NEWER_REQUIRED' });
  expect(await readFile(path, 'utf8')).toBe(marked);
  await rename(controlPath, controlPath + '.held');
  await unchanged(f.path, invalid);
  for (const bad of ['{', ' '.repeat(16385), control.replace('"generation":3', '"generation":4')]) {
    await writeFile(controlPath, bad, { mode: 0o600 }); await unchanged(f.path, invalid);
  }
  for (const broken of [control.replace('"schemaVersion":1', '"schemaVersion":2'), control.replace('"required":true,', ''), control.replace('"keep":', '"allow":true,"keep":')]) {
    await writeFile(controlPath, broken);
    await writeFile(f.path, JSON.stringify({ ...record, relocationControlSha256: createHash('sha256').update(broken).digest('hex') }));
    await unchanged(f.path, invalid);
  }
  await writeFile(f.path, marked);
  await writeFile(controlPath, control);
  await rename(proof, proof + '.held');
  await unchanged(f.path, refused);
  for (const delta of [{ revoked: true }, { generation: 2 }, { source: target }, { reference: 'other' }, { operation: 'new' },
    { principal: { ...principal, subject: 'another' } }, { validUntil: '2021-01-01T00:00:00Z' }, { validFrom: '2098-01-01T00:00:00Z' },
    { target: { ...target, schemaVersion: 3 } }, { target: { ...target, inode: '1' } }, { target: { ...target, machineDigest: '0'.repeat(64) } }, { schemaVersion: 2 }, { ruleId: 'other' }]) {
    await writeFile(proof, JSON.stringify({ ...permit, ...delta }), { mode: 0o600 }); await unchanged(f.path, refused);
  }
  for (const bad of ['{', ' '.repeat(16385), JSON.stringify(permit).replace('"revoked":false', '"revoked":true,"revoked":false')]) {
    await writeFile(proof, bad); await unchanged(f.path, refused);
  }
  await writeFile(proof, JSON.stringify(permit));
  await chmod(proof, 0o644); await unchanged(f.path, refused); await chmod(proof, 0o600);
  for (const delta of [{ revision: 'p2' }, { grants: [rule, { ...rule, id: 'deny', effect: 'deny' }] }]) {
    await writeFile(policyPath, JSON.stringify({ ...policy, ...delta })); await unchanged(f.path, refused);
  }
  await writeFile(policyPath, JSON.stringify(policy));
  const load = adapters.FilePolicySource.prototype.load;
  const policySpy = vi.spyOn(adapters.FilePolicySource.prototype, 'load');
  policySpy.mockImplementationOnce(async function (this: adapters.FilePolicySource) {
    const result = await load.call(this);
    await writeFile(policyPath, JSON.stringify({ ...policy, revision: 'p2' }));
    return result;
  });
  await unchanged(f.path, refused);
  await writeFile(policyPath, JSON.stringify(policy));
  const resolve = FileInstallationIdentityStore.prototype.resolvePlainRelocation;
  const lock = vi.spyOn(FileInstallationIdentityStore.prototype, 'resolvePlainRelocation');
  for (const change of [{ revoked: true }, { validUntil: '2090-01-01T00:00:00Z' }]) {
    lock.mockImplementationOnce(async function (this: FileInstallationIdentityStore, ...args) {
      await writeFile(proof, JSON.stringify({ ...permit, ...change }));
      return resolve.apply(this, args);
    });
    await unchanged(f.path, refused);
    await writeFile(proof, JSON.stringify(permit));
  }
  lock.mockRestore();
  const observed = await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: f.project })).inspectPlainRebinding(f.project);
  if (!observed.installationId) throw new Error('Fixture identity missing');
  const overlap = await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: f.project })).inspectPlainRebinding(f.root);
  expect(await overlap.permission?.()).toBeNull();
  await expect(engine.verifyMove(observed, principal, { class: 'moved', basis: 'macos-plain' }, observed.permission)).rejects.toMatchObject({ code: refused });
  for (const changed of [{ class: 'device-only' as const }, { captured: { ...observed.captured, inode: '123456' } }]) {
    await expect(engine.verifyMove({ ...observed, ...changed }, principal, { class: 'moved', basis: 'human-tty' }, observed.permission,
      { check: { observed, principal, projectRoot: f.project, permissionDigest: undefined, refresh: async () => ({ principal, admission: { class: 'moved', basis: 'human-tty' } }) } }))
      .rejects.toMatchObject({ code: refused });
  }
  for (const [lang, text] of [['en', 'local permission verified for this target'], ['tr', 'bu hedef için doğrulanmış yerel izin']] as const) {
    const args = ['init', 'identity', '--keep', '--lang', lang], context = { ...f.context, root: copy, env: ai.env };
    for (const dataRoot of ['/data/sales/.deckent', '/custom/data', target.canonicalRoot, null]) {
      if (dataRoot === null) await rename(proof, proof + '.absent');
      else await writeFile(proof, JSON.stringify({ ...permit, target: { ...target, canonicalRoot: dataRoot } }));
      f.output.length = 0;
      expect(await main([...args, '--json'], context)).toBe(78);
      const denial = JSON.parse(f.output.join(''));
      expectMoveRefusal(denial, lang, installationId, dataRoot, record.binding.machineDigest);
      f.output.length = 0;
      expect(await main(args, context)).toBe(78);
      expect(f.output.join('')).toContain(denial.message);
      if (dataRoot === null) await rename(proof + '.absent', proof);
    }
    for (const delta of [null, { policyRevision: 'stale' }, { target: { ...target, machineDigest: '0'.repeat(64) } },
      { target: { ...target, canonicalRoot: '/other/../unsafe/.deckent' } },
      { target: { ...target, canonicalRoot: '/unsafe\npath/.deckent' } }]) {
      await writeFile(proof, delta ? JSON.stringify({ ...permit, ...delta }) : '{');
      f.output.length = 0;
      expect(await main([...args, '--json'], context)).toBe(78);
      expect(JSON.parse(f.output.join('')).params).toEqual({ installationId });
      expect(f.output.join('')).toContain(lang === 'en' ? 'cannot identify' : 'belirlenemedi');
      expect(f.output.join('')).not.toContain(target.canonicalRoot);
      expect(f.output.join('')).not.toContain('/unsafe');
    }
    await writeFile(proof, JSON.stringify(permit));
    expect(await readFile(path, 'utf8')).toBe(marked);
    f.output.length = 0;
    expect(await main(['init', 'identity', '--keep', '--lang', lang], { ...f.context, env: ai.env })).toBe(0);
    expect(f.output.join('')).toContain(text);
    await writeFile(f.path, marked);
  }
  // A bindings file contributes to the effective revision even with no role assignments.
  await writeFile(policyPath, JSON.stringify({ ...policy, schemaVersion: 2, roles: [], separationOfDuties: [] }));
  await writeFile(join(f.project, '.deckent/bindings.json'), JSON.stringify({ schemaVersion: 3, revision: 'm1', bindings: [], modes: [] }), { mode: 0o600 });
  await unchanged(f.path, refused);
  const boundPermit = JSON.stringify({ ...permit, policyRevision: 'p1+m1' });
  await writeFile(proof, boundPermit);
  f.output.length = 0;
  expect(await main(['init', 'identity', '--keep', '--json'], { ...f.context, env: ai.env })).toBe(0);
  expect(JSON.parse(f.output.join(''))).toMatchObject({ installationId, basis: 'ai-policy', targetVerified: true });
  for (let i = 0; i < 2; i++) expect(await loadConfiguredInstallationIdentity(f.project, ai)).toMatchObject({ value: { installationId } });
  expect(JSON.parse(await readFile(f.path, 'utf8')).relocationControlSha256).toBe(JSON.parse(marked).relocationControlSha256);
  expect(await readFile(proof, 'utf8')).toBe(boundPermit);
  expect(await readFile(controlPath, 'utf8')).toBe(control);
  await unchanged(path, refused);
  vi.spyOn(platform, 'automationMarker').mockReturnValue(null);
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  expect(await resolveConfiguredInstallationIdentity(copy, 'keep', f.options)).toMatchObject({ installationId, basis: 'human-tty' });
  policySpy.mockRestore(); vi.restoreAllMocks();
}

it('keeps device-only open to AI without policy or witness; moved needs the exact fresh file rule', async () => {
  await protectedMove();
  const f = await fixture(), record = JSON.parse(await readFile(f.path, 'utf8'));
  // A live/N1-like platform v1 record: retain machine/path/inode, change only recorded device.
  const location = await stat(join(f.project, '.deckent'), { bigint: true });
  record.binding = { schemaVersion: 1, machineDigest: record.binding.machineDigest, canonicalRoot: join(f.project, '.deckent'), inode: String(location.ino), device: '0' };
  await writeFile(f.path, JSON.stringify(record));
  const witness = vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(false);
  const loadPolicy = vi.spyOn(adapters.FilePolicySource.prototype, 'load');
  const policyPath = join(f.project, '.deckent/policy.json'), policyBytes = await readFile(policyPath);
  await chmod(policyPath, 0o644); // FilePolicySource custody refuses this unreadable-as-authority policy.
  const aiOptions = { env: { ...f.options.env, AI_AGENT: '1' } };
  expect(await resolveConfiguredInstallationIdentity(f.project, 'keep', aiOptions)).toMatchObject({ class: 'device-only', basis: 'open-class' });
  expect(witness).not.toHaveBeenCalled();
  expect(loadPolicy).not.toHaveBeenCalled();
  // A moved root remains refused even if a marker-bearing caller owns a terminal.
  const next = JSON.parse(await readFile(f.path, 'utf8')); next.binding.canonicalRoot = f.original;
  await writeFile(f.path, JSON.stringify(next)); witness.mockResolvedValue(true);
  const before = await readFile(f.path);
  const actualMarker = platform.automationMarker;
  const markers = vi.spyOn(platform, 'automationMarker').mockImplementation((env, names) => actualMarker({ AI_AGENT: env['AI_AGENT'] }, names));
  vi.stubEnv('AI_AGENT', undefined);
  await expect(resolveConfiguredInstallationIdentity(f.project, 'keep', aiOptions)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
  vi.stubEnv('AI_AGENT', '1');
  await expect(resolveConfiguredInstallationIdentity(f.project, 'keep', f.options)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
  markers.mockRestore();
  expect(await readFile(f.path)).toEqual(before);
  const actor = readLocalOsIdentity(), rule = { id: 'explicit-rebind', effect: 'allow', actions: ['rebind'], scopes: 'all', principals: [{ issuer: actor.issuer, subject: actor.subject }],
    resource: { kind: 'installation', ids: ['moved'] } };
  await chmod(policyPath, 0o600);
  await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'fresh', restrictions: [], grants: [{ ...rule, resource: { ...rule.resource, ids: 'all' } }] }), { mode: 0o600 });
  await expect(resolveConfiguredInstallationIdentity(f.project, 'keep', aiOptions)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
  await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'fresh-exact', restrictions: [], grants: [rule] }), { mode: 0o600 });
  const exact = await readFile(policyPath);
  f.output.length = 0;
  expect(await main(['init', 'identity', '--keep', '--json'], { ...f.context, env: aiOptions.env })).toBe(0);
  expect(JSON.parse(f.output.join(''))).toMatchObject({ class: 'moved', basis: 'ai-policy' });
  expect(await readFile(policyPath)).toEqual(exact);
  expect(JSON.parse(await readFile(f.path, 'utf8')).lastResolution).not.toHaveProperty('class');
  next.binding.canonicalRoot = f.original; await writeFile(f.path, JSON.stringify(next));
  await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'deny-person', restrictions: [], grants: [{ ...rule, effect: 'deny' }] }));
  loadPolicy.mockClear(); vi.spyOn(platform, 'automationMarker').mockReturnValue(null);
  expect(await resolveConfiguredInstallationIdentity(f.project, 'keep', f.options)).toMatchObject({ class: 'moved', basis: 'human-tty' });
  expect(loadPolicy).not.toHaveBeenCalled();
  // Neither proof rewrites policy; restore is fixture-only.
  await writeFile(policyPath, policyBytes);
});

it('does not gate bind or strengthen, and macOS plain excludes only this installation or folder', async () => {
  const f = await fixture(), record = JSON.parse(await readFile(f.path, 'utf8'));
  const location = await stat(join(f.project, '.deckent'), { bigint: true });
  const weak = { schemaVersion: 2, strength: 'weak', source: 'location', canonicalRoot: join(f.project, '.deckent'), device: String(location.dev), inode: String(location.ino) };
  await writeFile(f.path, JSON.stringify({ ...record, binding: weak }));
  expect(await resolveConfiguredInstallationIdentity(f.project, 'keep', { env: { ...f.options.env, AI_AGENT: '1' } })).toMatchObject({ class: null, basis: 'open-class' });
  const config = await loadConfig(f.project, f.options);
  const attachment = vi.spyOn(adapters.FileProjectAttachmentStore.prototype, 'attachment').mockResolvedValue(null);
  const registration = vi.spyOn(adapters.FileProjectAttachmentStore.prototype, 'registration').mockResolvedValue(null);
  const plain = (platform: NodeJS.Platform = 'darwin', producer = false) => plainMacosRebinding(config, f.options, record.installationId, platform, producer);
  expect(await plain()).toBe(true); expect(await plain('linux')).toBe(false); expect(await plain('darwin', true)).toBe(false);
  attachment.mockResolvedValue({} as never); expect(await plain()).toBe(false); attachment.mockResolvedValue(null);
  expect(await plainMacosRebinding({ ...config, installation: { ...config.installation, sharedRegistrationId: 'registered' } }, f.options, record.installationId, 'darwin', false)).toBe(false);
  registration.mockResolvedValue({ source: { installationId: 'unrelated', projectRoot: '/unrelated' }, entries: [] } as never);
  expect(await plain()).toBe(true);
  for (const source of [{ installationId: record.installationId, projectRoot: '/unrelated' }, { installationId: 'unrelated', projectRoot: f.project }]) {
    registration.mockResolvedValue({ source, entries: [], unregistered: true } as never); expect(await plain()).toBe(false);
  }
  registration.mockResolvedValue({ source: { installationId: 'unrelated', projectRoot: '/unrelated' }, entries: [{ attachment: { location: { canonicalRoot: f.project } } }], unregistered: true } as never);
  expect(await plain()).toBe(false);
  expect(platform.ErrorRegistry.createError('INSTALLATION_IDENTITY_REBIND_REQUIRED', { locale: 'en', params: { platform: 'darwin' } }).message)
    .toBe('This installation was moved or copied. Accepting it needs the explicit rebinding rule in the policy file (closed by default). A person check is not available on this platform yet.');
});

it('the adapter keep port refuses moved identity in the witnessed=true backup-restore path', async () => {
  const f = await fixture(), bytes = await readFile(f.path);
  const layout = resolveProductLayout({ projectRoot: f.original }), owner = readLocalOsIdentity();
  const registration = installationRegistrationSchema.parse({ schemaVersion: 1, registrationId: f.identity.installationId,
    source: { projectRoot: f.original, layoutRoot: layout.root, bootstrapConfigPath: layout.bootstrapConfigPath,
      layoutRevision: layout.revision, installationId: f.identity.installationId, projectId: f.projectIdentity.projectId,
      companyId: 'local', scopeId: 's', owner: { issuer: owner.issuer, subject: owner.subject },
      location: { canonicalRoot: layout.root, device: '0', inode: '1' } }, entries: [] });
  // Exercise the source branch itself. Shared restores ordinarily take the reference branch.
  vi.spyOn(engine.ProjectAttachmentRelocationApplication.prototype, 'apply').mockImplementation(async function (this: engine.ProjectAttachmentRelocationApplication, _scope, witnessed) {
    expect(witnessed).toBe(true);
    const ports = (this as unknown as { ports: { store: adapters.FileProjectAttachmentStore;
      reconcileSource(record: ReadableInstallationRegistration, restore: boolean): Promise<unknown> } }).ports;
    await ports.store.hold(() => ports.reconcileSource(registration, true));
    throw new Error('MOVED_BACKUP_KEEP_MUST_REFUSE');
  });
  await expect(adapters.relocateInstallationProjectReference(f.project, 's', f.options, async () => { throw new Error('SOURCE_MUST_NOT_RUN'); }, true))
    .rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
  expect(await readFile(f.path)).toEqual(bytes);
});
