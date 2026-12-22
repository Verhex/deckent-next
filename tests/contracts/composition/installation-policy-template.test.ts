import { FIRST_RUN_V16_RULE_IDS, FIRST_RUN_V18_RULE_IDS, FIRST_RUN_V19_RULE_IDS } from '../support/first-run-v16.js';
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallation, inspectPolicyTemplate, previewPolicyTemplateInstallation, upgradePolicyTemplateInstallation as upgradeInstallation } from '#composition/core/installation/index.js';
import { applySetupPermissions, configuredSetup, observeSetupPermissions } from '#composition/core/setup/index.js';
import { main as cliMain } from '#composition/core/cli/index.js';
import { main } from '#surfaces/index.js';
import * as adapterModule from '#adapters/index.js';
import { FileInstallationIdentityStore, readLocalOsIdentity } from '#adapters/index.js';

import { FIRST_RUN_TOOL_NAMES, PermissionModeApplication, type SetupStage } from '#engine/index.js';
import { ErrorRegistry, clearConfigCache, resolveProductLayout, sha256 } from '#platform/index.js';
import { installationBindingNotRunReason } from '../support/binding-capability.js';
import { FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, FIRST_RUN_POLICY_TEMPLATE_VERSION, POLICY_CHANGE_MAX, firstRunExecutionRules, firstRunPolicyTemplate, policyFileSchema } from '#domain/index.js';
import { FIRST_RUN_V15_RULE_IDS } from '../support/first-run-v15.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { unsetRunnerMarkers } from '../support/person-env.js';

// Historical fixtures before v16 exclude both later additive deltas.
const POST_V15_RULE_IDS: readonly string[] = [...FIRST_RUN_V16_RULE_IDS, 'first-run-first-commit', ...FIRST_RUN_V18_RULE_IDS, ...FIRST_RUN_V19_RULE_IDS, ...FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, ...FIRST_RUN_CURRENT_UPGRADE_RULE_IDS];
/** I-POL (alpha.48): the v13 delta; an older template reconstructed from the current one leaves it out, and the upgrade adds it last. */
/** The v13 delta (I-POL) and the current v14 delta (S4): the rules added after v12, in plan order. */
const V13: readonly string[] = ['first-run-execution-environment-install', 'first-run-installation-repair', 'first-run-model-deactivation', 'first-run-decision-inspect', 'first-run-monitor-scope-diagnostics', 'first-run-standing-grants-all', 'first-run-mcp-observe-pool', 'first-run-memory-inspect', 'first-run-mcp-observe-memory', ...FIRST_RUN_V15_RULE_IDS, ...POST_V15_RULE_IDS];

/** SEC-1 (I-POL): `init policy --upgrade --apply` is an authority write and vitest has no terminal, so this file attests the witness; the refusal
 * without one is tests/contracts/composition/policy-upgrade-witness.test.ts. */
const upgradePolicyTemplateInstallation = (...args: Parameters<typeof upgradeInstallation>) =>
  upgradeInstallation(args[0], args[1], args[2], args[3], { ...args[4], env: args[4]?.env ?? { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DECKENT_GLOBAL_HOME: process.env.DECKENT_GLOBAL_HOME } }, args[5], args[6], { attest: async () => true });
const bindingNotRun = await installationBindingNotRunReason();

// SCR-B (owner 2026-09-28, checkpoint option B, proof/SCR-B-2026-09-28/review.md): a real journal + real adapters
// end to end. W5: no Docker or pool; absent config and ledger are initialized for the first session.
const roots: string[] = [];
beforeEach(unsetRunnerMarkers); // M1: an in-process person journey: the runner's own markers are not this person's
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function project() { const root = await mkdtemp(join(tmpdir(), 'deckent-policy-template-')); roots.push(root); return root; }

describe.skipIf(process.platform === 'win32')('requires POSIX local principal and private installation journal', () => {
it('previews without touching disk, then a real apply journals and writes policy.json + bindings.json privately; a repeated apply is a byte-identical replay', async () => {
  const root = await project();
  const preview = await previewPolicyTemplateInstallation(root, 'installation');
  expect(preview).toMatchObject({ status: 'preview', scopeId: 'installation', template: { id: 'first-run-template', version: FIRST_RUN_POLICY_TEMPLATE_VERSION } });
  await expect(stat(join(root, '.deckent'))).rejects.toMatchObject({ code: 'ENOENT' });
  const fresh = preview.policy as { grants: { id: string }[] };
  expect(preview.template.version).toBe(20);
  expect(fresh.grants.filter(rule => FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS.includes(rule.id))).toHaveLength(4);
  expect(fresh.grants.some(rule => FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.includes(rule.id))).toBe(false);
  const identity = readLocalOsIdentity();
  expect(preview.principal).toEqual({ issuer: identity.issuer, subject: identity.subject });
  expect(await inspectPolicyTemplate(root)).toBeNull(); // no policy file yet

  const result = await applyPolicyTemplateInstallation(root, 'installation');
  expect(result).toMatchObject({ status: 'installed', template: { id: 'first-run-template', version: FIRST_RUN_POLICY_TEMPLATE_VERSION }, scopeId: 'installation' });
  const policyPath = join(root, '.deckent/policy.json'), bindingsPath = join(root, '.deckent/bindings.json');
  const policyBytes = await readFile(policyPath, 'utf8'), bindingsBytes = await readFile(bindingsPath, 'utf8');
  const identityPaths = ['installation-identity', 'project-identity'].map(name => join(root, '.deckent', name, 'identity.json'));
  const identities = await Promise.all(identityPaths.map(path => readFile(path, 'utf8')));
  expect(JSON.parse(identities[0]!)).toHaveProperty('installationId'); expect(JSON.parse(identities[1]!)).toHaveProperty('projectId');
  expect(JSON.parse(policyBytes)).toMatchObject({ schemaVersion: 2, revision: expect.stringMatching(/^a-/u) });
  expect(JSON.parse(policyBytes).roles).toContainEqual(expect.objectContaining({ id: expect.stringMatching(/^sr-/u) }));
  expect(JSON.parse(bindingsBytes)).toMatchObject({ schemaVersion: 3, revision: expect.stringMatching(/^a-/u), bindings: [expect.objectContaining({ id: expect.stringMatching(/^sr-/u) })], modes: [] });
  expect((await stat(policyPath)).mode & 0o777).toBe(0o600); expect((await stat(bindingsPath)).mode & 0o777).toBe(0o600);

  expect(await inspectPolicyTemplate(root)).toEqual({ id: 'first-run-template', version: FIRST_RUN_POLICY_TEMPLATE_VERSION }); // separate committed data rows preserve recognition

  const replay = await applyPolicyTemplateInstallation(root, 'installation');
  expect(replay).toMatchObject({ status: 'replayed' });
  expect(await readFile(policyPath, 'utf8')).toBe(policyBytes);
  expect(await readFile(bindingsPath, 'utf8')).toBe(bindingsBytes);
  expect(await Promise.all(identityPaths.map(path => readFile(path, 'utf8')))).toEqual(identities);
  // KC-R5 P1: the fresh first publication bound its project before commit (guard names P, no unproven flag). A committed replay never re-creates a
  // lost project or reports success without its binding; a pre-R4 pair (no guard) still replays and stays enrollable.
  const guardPath = join(dirname(identityPaths[0]!), 'catalog-project.v1.json'), projectDir = dirname(identityPaths[1]!);
  const bound = { guard: JSON.parse(await readFile(guardPath, 'utf8')), flag: await stat(join(projectDir, 'catalog-unproven.v1.json')).then(() => true, () => false) };
  expect(bound).toEqual({ guard: { schemaVersion: 1, projectId: JSON.parse(identities[1]!).projectId }, flag: false });
  await rename(projectDir, `${projectDir}.lost`);
  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'PROJECT_IDENTITY_UNAVAILABLE' });
  expect(await stat(projectDir).then(() => 'present', () => 'absent')).toBe('absent');
  await rename(`${projectDir}.lost`, projectDir); const guardBytes = await readFile(guardPath); await rm(guardPath);
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'replayed' });
  expect(await stat(guardPath).then(() => 'present', () => 'absent')).toBe('absent');
  // KC-R7 (Astra R6 item 2): an unguarded project with a valid or a corrupt unproven flag is no pre-R4 pair: the replay refuses, keeps the flag
  // and writes no guard.
  const flagPath = join(projectDir, 'catalog-unproven.v1.json'), unguarded = async () => ({ replay: await applyPolicyTemplateInstallation(root, 'installation')
    .then(result => result.status, (error: { code?: string }) => error.code), flag: await readFile(flagPath, 'utf8').catch(() => null), guard: await stat(guardPath).then(() => 'present', () => 'absent') });
  const flagged = [];
  for (const bytes of ['{"schemaVersion":1}\n', '{corrupt']) { await writeFile(flagPath, bytes, { mode: 0o600 }); flagged.push({ ...await unguarded(), written: bytes }); await rm(flagPath); }
  expect.soft(flagged.map(({ replay, flag, guard, written }) => ({ replay, kept: flag === written, guard })))
    .toEqual(Array(2).fill({ replay: 'PROJECT_IDENTITY_UNAVAILABLE', kept: true, guard: 'absent' }));
  await writeFile(guardPath, guardBytes, { mode: 0o600 });
  // KC-R7 (Astra R6 item 1): the whole installation identity directory is gone: the replay only reads it, refuses typed and creates no identity
  // and no guard; with the original directory back the replay passes.
  const identityDir = dirname(identityPaths[0]!);
  await rename(identityDir, `${identityDir}.lost`);
  // KC-R7b: the missing directory names the complete-set restore; an unreadable one keeps the access text.
  const replayText = () => applyPolicyTemplateInstallation(root, 'installation').then(result => result.status, (error: { code?: string; message?: string }) =>
    `${error.code}|${error.message?.includes('deckent backup restore --scope') ? 'restore' : error.message?.includes('Check access') ? 'access' : error.message}`);
  const lostIdentity = await replayText();
  expect.soft({ lostIdentity, created: await stat(identityDir).then(() => 'present', () => 'absent') }).toEqual({ lostIdentity: 'INSTALLATION_IDENTITY_UNAVAILABLE|restore', created: 'absent' });
  await rm(identityDir, { recursive: true, force: true }); await rename(`${identityDir}.lost`, identityDir);
  await chmod(identityDir, 0o000); const unreadable = await replayText(); await chmod(identityDir, 0o700);
  expect.soft(unreadable).toBe('INSTALLATION_IDENTITY_UNAVAILABLE|access');
  // KC-R8 (Astra R7): an installation over an existing ledger journals no ledger target; its committed replay only reads the installation
  // identity too: a lost directory refuses and is not re-created, and the original directory replays.
  const prior = await project(), priorData = join(prior, '.deckent'), priorIdentity = join(priorData, 'installation-identity');
  await mkdir(join(priorData, 'state'), { recursive: true, mode: 0o700 }); await writeFile(join(priorData, 'state/ledger.db'), '', { mode: 0o600 });
  const priorRun = () => applyPolicyTemplateInstallation(prior, 'installation').then(result => result.status, (error: { code?: string; message?: string }) =>
    `${error.code}|${error.message?.includes('deckent backup restore --scope') ? 'restore' : error.message}`);
  // KC-R10 (Astra R8): both identities are published before the commit. A write failure or process loss between the journal and the first
  // identity, or between the first and the second, leaves the journal pending; the same command resumes and keeps the first identity.
  const present = (path: string) => stat(path).then(() => 'present', () => 'absent');
  const ownership = async () => ({ guard: await readFile(join(priorIdentity, 'catalog-project.v1.json'), 'utf8').then(JSON.parse, () => null),
    flag: await present(join(priorData, 'project-identity/catalog-unproven.v1.json')) });
  const interrupt = async (store: { prototype: { loadOrCreate(): Promise<unknown> } }) => {
    const failed = vi.spyOn(store.prototype, 'loadOrCreate').mockRejectedValueOnce(new Error('KC_R10_INTERRUPTED'));
    try {
      return { run: await priorRun(), phase: JSON.parse(await readFile(join(priorData, 'installation/journal.json'), 'utf8')).phase,
        installation: await present(priorIdentity), project: await present(join(priorData, 'project-identity')), ...await ownership() };
    } finally { failed.mockRestore(); }
  };
  const beforeFirst = await interrupt(FileInstallationIdentityStore), beforeSecond = await interrupt(adapterModule.FileProjectIdentityStore);
  const firstId = await readFile(join(priorIdentity, 'identity.json'), 'utf8').catch(() => null);
  expect.soft({ beforeFirst, beforeSecond }).toEqual({ beforeFirst: { run: 'undefined|KC_R10_INTERRUPTED', phase: 'pending', installation: 'absent', project: 'absent', guard: null, flag: 'absent' },
    beforeSecond: { run: 'undefined|KC_R10_INTERRUPTED', phase: 'pending', installation: 'present', project: 'absent', guard: null, flag: 'absent' } });
  const priorInstall = await priorRun(), priorJournal = JSON.parse(await readFile(join(priorData, 'installation/journal.json'), 'utf8')) as { phase: string; resources: { resource: string }[] };
  const priorId = await readFile(join(priorIdentity, 'identity.json'), 'utf8'); expect.soft({ firstKept: priorId === firstId, ...await ownership() }).toEqual({ firstKept: true, guard: null, flag: 'present' });
  await rename(priorIdentity, `${priorIdentity}.lost`);
  const priorLost = await priorRun(), priorCreated = await stat(priorIdentity).then(() => 'present', () => 'absent');
  await rm(priorIdentity, { recursive: true, force: true }); await rename(`${priorIdentity}.lost`, priorIdentity);
  expect.soft({ priorInstall, phase: priorJournal.phase, ledgerTarget: priorJournal.resources.some(item => item.resource === 'ledger'), priorLost, priorCreated,
    priorBack: await priorRun(), sameId: await readFile(join(priorIdentity, 'identity.json'), 'utf8') === priorId })
    .toEqual({ priorInstall: 'installed', phase: 'committed', ledgerTarget: false, priorLost: 'INSTALLATION_IDENTITY_UNAVAILABLE|restore', priorCreated: 'absent', priorBack: 'replayed', sameId: true });
  // KC-R9: the same replay only reads the project identity too: a lost project folder refuses, none is re-created; the original replays.
  const priorProject = join(prior, '.deckent', 'project-identity'), priorProjectId = await readFile(join(priorProject, 'identity.json'), 'utf8');
  await rename(priorProject, `${priorProject}.lost`);
  const projectLost = (await priorRun()).split('|')[0], projectCreated = await stat(priorProject).then(() => 'present', () => 'absent');
  await rm(priorProject, { recursive: true, force: true }); await rename(`${priorProject}.lost`, priorProject);
  expect.soft({ projectLost, projectCreated, projectBack: await priorRun(), sameProject: await readFile(join(priorProject, 'identity.json'), 'utf8') === priorProjectId })
    .toEqual({ projectLost: 'PROJECT_IDENTITY_UNAVAILABLE', projectCreated: 'absent', projectBack: 'replayed', sameProject: true });
  // KC-R8: the missing-identity text names every recovery step in both languages: all writers stopped, the project and data folders kept,
  // an empty target, reconciliation after the backup; it never confirms the occupied root.
  const recovery = (['en', 'tr'] as const).map(locale => ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE', { locale, params: { state: 'missing', root: '/r', data: '/d' } }).message);
  expect.soft(recovery.map(text => [/everything that writes|yazan her şeyi/u, /\(\/r\)[^.]*\(\/d\)[^.]*(aside|bir kenara)/u, /--target <(empty-folder|boş-klasör)>/u, /reconcile|uzlaştırın/u]
    .map(pattern => pattern.test(text)).concat(text.includes('--confirm-target')))).toEqual(Array(2).fill([true, true, true, true, false]));
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'replayed' });
  // A failed binding write before commit is an explicit refusal that leaves the journal pending; the resume binds one project, the same one.
  const second = await project(), secondLayout = resolveProductLayout({ projectRoot: second });
  const loadOrCreate = FileInstallationIdentityStore.prototype.loadOrCreate, locked = vi.spyOn(FileInstallationIdentityStore.prototype, 'loadOrCreate')
    .mockImplementationOnce(async function (this: FileInstallationIdentityStore) { const value = await loadOrCreate.call(this); await chmod(join(secondLayout.root, 'installation-identity'), 0o500); return value; });
  const refused = await applyPolicyTemplateInstallation(second, 'installation').then(result => result.status, (error: { code?: string }) => error.code);
  locked.mockRestore(); await chmod(join(secondLayout.root, 'installation-identity'), 0o700);
  expect.soft({ refused, journal: JSON.parse(await readFile(join(second, '.deckent/installation/journal.json'), 'utf8')).phase }).toEqual({ refused: 'PROJECT_IDENTITY_UNAVAILABLE', journal: 'pending' });
  expect.soft((await applyPolicyTemplateInstallation(second, 'installation')).status).toBe('installed');
  const secondProject = JSON.parse(await readFile(join(second, '.deckent/project-identity/identity.json'), 'utf8')).projectId;
  expect(await readFile(join(secondLayout.root, 'installation-identity/catalog-project.v1.json'), 'utf8').then(JSON.parse, () => null)).toEqual({ schemaVersion: 1, projectId: secondProject });

  // An interruption after the policy reached disk and before the bindings: the resume is the same fresh transaction and binds its project.
  const third = await project(), publish = adapterModule.publishInstallationFile;
  const crash = vi.spyOn(adapterModule, 'publishInstallationFile').mockImplementation(async (request, ...rest) => {
    if (request.path.endsWith('bindings.json')) { crash.mockRestore(); throw new Error('SIMULATED_CRASH'); }
    return publish(request, ...rest);
  });
  await expect(applyPolicyTemplateInstallation(third, 'installation')).rejects.toThrow('SIMULATED_CRASH'); crash.mockRestore();
  expect(await stat(join(third, '.deckent/policy.json')).then(() => 'present', () => 'absent')).toBe('present');
  expect((await applyPolicyTemplateInstallation(third, 'installation')).status).toBe('installed');
  expect(await readFile(join(third, '.deckent/installation-identity/catalog-project.v1.json'), 'utf8').then(JSON.parse, () => null))
    .toEqual({ schemaVersion: 1, projectId: JSON.parse(await readFile(join(third, '.deckent/project-identity/identity.json'), 'utf8')).projectId });

  // F7: setup's language write advances config after the first publication; replay must retain that audited progress.
  const configPath = join(root, '.deckent/config.json'), journalPath = join(root, '.deckent/installation/journal.json');
  const initial = await readFile(configPath, 'utf8');
  const journalBytes = await readFile(journalPath, 'utf8');
  const app = createConfiguredConfigApplication(root), principal = await resolveConfiguredConfigPrincipal(root, 'installation');
  await app.set({ keyPath: 'language', value: 'en', layer: 'project', principal, scopeId: 'installation', commandId: 'f7-language-en' });
  const earlier = await readFile(configPath, 'utf8');
  await app.set({ keyPath: 'language', value: 'tr', layer: 'project', principal, scopeId: 'installation', commandId: 'f7-language-tr' });
  const advanced = await readFile(configPath, 'utf8');
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'replayed' });
  expect(await readFile(configPath, 'utf8')).toBe(advanced);
  expect(await readFile(journalPath, 'utf8')).toBe(journalBytes);
  // A valid but unrecorded config edit is still drift; so is a removed policy grant. Neither may be restored by replay.
  const unrecorded = `${JSON.stringify({ ...JSON.parse(advanced), language: 'en' })}\n`;
  await writeFile(configPath, unrecorded);
  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED' });
  expect(await readFile(configPath, 'utf8')).toBe(unrecorded);
  await writeFile(configPath, earlier); // rolling back to a once-audited state is also an unrecorded change
  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED' });
  await writeFile(configPath, initial); // the journal's original bytes must also agree with the latest audited state
  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED' });
  expect(await readFile(configPath, 'utf8')).toBe(initial);
  await writeFile(configPath, advanced);
  const changedPolicy = JSON.parse(policyBytes); changedPolicy.grants.pop();
  await writeFile(policyPath, `${JSON.stringify(changedPolicy)}\n`);
  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED' });
  expect(JSON.parse(await readFile(policyPath, 'utf8'))).toEqual(changedPolicy);
  expect(await readFile(journalPath, 'utf8')).toBe(journalBytes);
});

// G2-1 (analysis 2026-10-18, owner-approved): init gives a new data root its own .gitignore, so `git add -A` in the project never commits the
// approval integrity key, the ledger, the policy or the sessions; `.deckent/docs` (the project's own tracked documents) stays addable.
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=/dev/null', ...args], { cwd, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
it('writes .deckent/.gitignore on a new data root: git add -A takes the project and .deckent/docs, never the product state; replay keeps it', async () => {
  const root = await project();
  git(root, 'init', '-q');
  await writeFile(join(root, 'README.md'), 'project\n');
  await applyPolicyTemplateInstallation(root, 'installation');
  const ignore = join(root, '.deckent/.gitignore'), bytes = await readFile(ignore, 'utf8');
  expect(bytes).toBe('/*\n!/docs/\n'); expect((await stat(ignore)).mode & 0o777).toBe(0o600);
  // Keep the installer's real integrity key: replay now verifies its sealed history even when config is unchanged.
  const authorityPath = join(root, '.deckent/approvals/authority.key'), authorityBytes = await readFile(authorityPath);
  // Product state as a running installation holds it, beside a tracked document.
  for (const [file, content] of [['state/terminal-history.jsonl', '{}'], ['live-data/state/ledger.db', 'x'], ['docs/core-memory/MEMORY.md', '# m']]) {
    await mkdir(join(root, '.deckent', file, '..'), { recursive: true }); await writeFile(join(root, '.deckent', file), `${content}\n`);
  }
  git(root, 'add', '-A');
  expect(git(root, 'ls-files').trim().split('\n').sort()).toEqual(['.deckent/docs/core-memory/MEMORY.md', 'README.md']);
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'replayed' });
  expect(await readFile(ignore, 'utf8')).toBe(bytes);
  expect(await readFile(authorityPath)).toEqual(authorityBytes);
});

it('keeps the dogfood repository\'s own .deckent/docs allowlist: the data-root rule leaves what lies under docs to the root .gitignore', async () => {
  const root = await project();
  git(root, 'init', '-q');
  // The Deckent repository's root rules for its tracked core-memory (repository .gitignore, unchanged).
  await writeFile(join(root, '.gitignore'), ['.deckent/*', '!.deckent/docs/', '.deckent/docs/*', '!.deckent/docs/core-memory/', '!.deckent/docs/decisions/', ''].join('\n'));
  await applyPolicyTemplateInstallation(root, 'installation');
  for (const file of ['docs/core-memory/law.md', 'docs/decisions/d.md', 'docs/scratch/note.md', 'approvals/authority.key']) {
    await mkdir(join(root, '.deckent', file, '..'), { recursive: true }); await writeFile(join(root, '.deckent', file), 'x\n');
  }
  git(root, 'add', '-A');
  expect(git(root, 'ls-files').trim().split('\n').sort()).toEqual(['.deckent/docs/core-memory/law.md', '.deckent/docs/decisions/d.md', '.gitignore']);
});

it('never writes over a .gitignore already in the data root, whatever its mode or content; the install still completes', async () => {
  const root = await project();
  await mkdir(join(root, '.deckent'), { mode: 0o700 }); await writeFile(join(root, '.deckent/.gitignore'), 'mine\n', { mode: 0o644 });
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'installed' });
  expect(await readFile(join(root, '.deckent/.gitignore'), 'utf8')).toBe('mine\n'); expect((await stat(join(root, '.deckent/.gitignore'))).mode & 0o777).toBe(0o644);
  expect(await applyPolicyTemplateInstallation(root, 'installation')).toMatchObject({ status: 'replayed' });
});

it('migrates exactly an untouched first-run v4 policy to v7 (v5 owner 2026-10-07): preview reads only, apply writes once through the authority writer, bindings stay', async () => {
  const root = await project();
  await applyPolicyTemplateInstallation(root, 'installation');
  const policyPath = join(root, '.deckent/policy.json'), bindingsPath = join(root, '.deckent/bindings.json');
  const templateFixture = firstRunPolicyTemplate({ scopeId: 'installation', principal: readLocalOsIdentity(), ...FIRST_RUN_TOOL_NAMES });
  await writeFile(join(root, '.deckent/bindings.json'), `${JSON.stringify(templateFixture.bindings)}\n`);
  const v5 = templateFixture.policy as { revision: string; grants: { id: string; resource: { ids: unknown } }[] };
  // The bytes alpha.10 `init policy` wrote: v5 without the MCP rules, read tools without the proposal tool, the v4 revision.
  const v4 = { ...v5, revision: 'first-run-template-v4', grants: v5.grants.filter(grant => !grant.id.startsWith('first-run-mcp-observe-') && !V13.includes(grant.id) && !['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-provider-spending', 'first-run-backup', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', 'first-run-scope-inspect', 'first-run-service-shutdown'].includes(grant.id))
    .map(grant => grant.id === 'first-run-read-tools' ? { ...grant, resource: { ...grant.resource, ids: (grant.resource.ids as string[]).filter(name => name !== 'propose_mcp_server') } } : grant) };
  await writeFile(policyPath, `${JSON.stringify(v4)}\n`, { mode: 0o600 });
  const bindingsBefore = await readFile(bindingsPath, 'utf8'), v4Bytes = await readFile(policyPath, 'utf8');
  expect(await inspectPolicyTemplate(root)).toEqual({ id: 'first-run-template', version: 4 });

  const preview = await upgradePolicyTemplateInstallation(root, 'installation', false);
  expect(preview).toMatchObject({ status: 'preview', template: { to: 20 } });
  expect(preview.rules.map(rule => (rule as { id: string }).id)).toEqual(['first-run-read-tools', 'first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-provider-spending', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', 'first-run-scope-inspect', 'first-run-service-shutdown', ...V13]);
  expect(await readFile(policyPath, 'utf8')).toBe(v4Bytes);

  expect(await upgradePolicyTemplateInstallation(root, 'installation', true)).toMatchObject({ status: 'upgraded', template: { to: 20 } });
  expect(JSON.parse(await readFile(policyPath, 'utf8'))).toEqual({ ...v5, revision: expect.stringMatching(/^a-/u), grants: [...v5.grants, ...preview.rules.filter((rule: unknown) => FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.includes((rule as { id: string }).id))] });
  expect(await readFile(bindingsPath, 'utf8')).toBe(bindingsBefore);
  expect((await stat(policyPath)).mode & 0o777).toBe(0o600);
  expect(await inspectPolicyTemplate(root)).toBeNull(); // adding the separate family is an administered revision, not a new baseline
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true)).toMatchObject({ status: 'current' });
});

it('upgrades a changed v4 policy additively (owner 2026-10-07): hand-added and edited rules stay, a same-id rule with other content is a named conflict, wire-name MCP rules are named; on the previewed revision only; a second run is current', async () => {
  const root = await project();
  await applyPolicyTemplateInstallation(root, 'installation');
  const policyPath = join(root, '.deckent/policy.json'), bindingsPath = join(root, '.deckent/bindings.json');
  const templateFixture = firstRunPolicyTemplate({ scopeId: 'installation', principal: readLocalOsIdentity(), ...FIRST_RUN_TOOL_NAMES });
  await writeFile(join(root, '.deckent/bindings.json'), `${JSON.stringify(templateFixture.bindings)}\n`);
  const v5 = templateFixture.policy as { grants: { id: string; principals: unknown; resource: { ids: unknown } }[] };
  const person = v5.grants[0]!.principals;
  const wire = { id: 'hand-mcp-github', effect: 'allow', actions: ['invoke'], scopes: ['installation'], principals: person, resource: { kind: 'agent-tool', ids: ['mcp__github__search'] } };
  const odd = { id: 'first-run-approvals', effect: 'allow', actions: ['inspect'], scopes: ['installation'], principals: person, resource: { kind: 'approval', ids: 'all' } };
  const edited = { ...v5, revision: 'a-0000000000000000000000000000000000000000', grants: [...v5.grants.filter(grant => !grant.id.startsWith('first-run-mcp-observe-') && !V13.includes(grant.id) && !['first-run-mcp-servers', 'first-run-mcp-call-operation',
    'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-provider-spending', 'first-run-backup', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt'].includes(grant.id)).map(grant => grant.id === 'first-run-read-tools' ? { ...grant, resource: { ...grant.resource,
    ids: (grant.resource.ids as string[]).filter(name => name !== 'propose_mcp_server') } } : grant), wire, odd] };
  await writeFile(policyPath, `${JSON.stringify(edited)}\n`, { mode: 0o600 });
  const bindingsBefore = await readFile(bindingsPath, 'utf8');
  const preview = await upgradePolicyTemplateInstallation(root, 'installation', false);
  expect(preview).toMatchObject({ status: 'preview', revision: edited.revision, conflicts: ['first-run-approvals'], wireRules: ['hand-mcp-github'] });
  expect(preview.rules.map(rule => (rule as { id: string }).id)).toEqual(['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-mcp-propose-tool', 'first-run-policy-administer', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-provider-spending', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].filter(id => !FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.includes(id)).slice(0, POLICY_CHANGE_MAX).concat(FIRST_RUN_CURRENT_UPGRADE_RULE_IDS)); // baseline batch, then the separate execution publication; one policy change holds POLICY_CHANGE_MAX rules; the rest is the next run's
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true, 'stale')).toMatchObject({ status: 'conflict' });
  const applied = await upgradePolicyTemplateInstallation(root, 'installation', true, preview.expect!);
  expect(applied).toMatchObject({ status: 'upgraded' });
  const after = JSON.parse(await readFile(policyPath, 'utf8')) as { revision: string; grants: { id: string }[] };
  expect(after.revision).not.toBe(edited.revision);
  expect(after.grants.slice(0, edited.grants.length)).toEqual(edited.grants); // nothing removed or replaced
  expect(after.grants.map(grant => grant.id).slice(edited.grants.length)).toEqual(preview.rules.map(rule => (rule as { id: string }).id));
  expect(await readFile(bindingsPath, 'utf8')).toBe(bindingsBefore);
  // Since v15 the plan is longer than one policy change (since v19 three): the same run again adds the rest (add-only), a fourth is current.
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true)).toMatchObject({ status: 'upgraded' });
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true)).toMatchObject({ status: 'upgraded' });
  const rest = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { id: string }[] };
  expect(rest.grants.slice(0, after.grants.length)).toEqual(after.grants);
  const again = await upgradePolicyTemplateInstallation(root, 'installation', true);
  expect(again).toMatchObject({ status: 'current', conflicts: ['first-run-approvals'] });
  expect(JSON.parse(await readFile(policyPath, 'utf8'))).toEqual(rest);
});

it('security (lead 2026-10-07): only the installation owner may use the direct upgrade, and a read rule for `all` principals is nobody\'s; nothing is written either way', async () => {
  const root = await project();
  await applyPolicyTemplateInstallation(root, 'installation');
  const policyPath = join(root, '.deckent/policy.json');
  const templateFixture = firstRunPolicyTemplate({ scopeId: 'installation', principal: readLocalOsIdentity(), ...FIRST_RUN_TOOL_NAMES });
  await writeFile(join(root, '.deckent/bindings.json'), `${JSON.stringify(templateFixture.bindings)}\n`);
  const v5 = templateFixture.policy as { grants: { id: string; principals: unknown; resource: { ids: unknown } }[] };
  const v4 = { ...v5, revision: 'first-run-template-v4', grants: v5.grants.filter(grant => !grant.id.startsWith('first-run-mcp-observe-') && !V13.includes(grant.id) && !['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-policy-administer',
    'first-run-approvals'].includes(grant.id)) };
  await writeFile(policyPath, `${JSON.stringify(v4)}\n`, { mode: 0o600 });
  const before = await readFile(policyPath, 'utf8');
  // Another local user (the files' owner uid is not theirs): refused before anything is read or written; the governed path is named.
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true, undefined, {}, (process.getuid?.() ?? 0) + 1)).toMatchObject({ status: 'unavailable', reason: 'not-owner' });
  expect(await upgradePolicyTemplateInstallation(root, 'installation', false, undefined, {}, (process.getuid?.() ?? 0) + 1)).toMatchObject({ status: 'unavailable', reason: 'not-owner' });
  expect(await readFile(policyPath, 'utf8')).toBe(before);
  // A first-run read rule for every principal proves no owner: unavailable, bytes unchanged.
  const open = { ...v4, revision: 'a-open', grants: v4.grants.map(grant => grant.id === 'first-run-read-tools' ? { ...grant, principals: 'all' } : grant) };
  await writeFile(policyPath, `${JSON.stringify(open)}\n`, { mode: 0o600 });
  const openBytes = await readFile(policyPath, 'utf8');
  expect(await upgradePolicyTemplateInstallation(root, 'installation', true)).toMatchObject({ status: 'unavailable', reason: 'not-this-person' });
  expect(await readFile(policyPath, 'utf8')).toBe(openBytes);
});

it('never overwrites an existing, different policy.json: apply refuses before any journal entry, the file stays byte-identical, and doctor does not recognize it', async () => {
  const root = await project();
  await mkdir(join(root, '.deckent'), { mode: 0o700, recursive: true });
  const before = `${JSON.stringify({ schemaVersion: 1, revision: 'hand-authored', grants: [], restrictions: [] })}\n`;
  await writeFile(join(root, '.deckent/policy.json'), before, { mode: 0o600 });
  expect(await inspectPolicyTemplate(root)).toBeNull();

  await expect(applyPolicyTemplateInstallation(root, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CONFLICT' });

  expect(await readFile(join(root, '.deckent/policy.json'), 'utf8')).toBe(before);
  await expect(stat(join(root, '.deckent/bindings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(root, '.deckent/installation/journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await inspectPolicyTemplate(root)).toBeNull();
});

it('two different scopes cannot both occupy the same project\'s one installation journal', async () => {
  const root = await project();
  await applyPolicyTemplateInstallation(root, 'installation');
  await expect(applyPolicyTemplateInstallation(root, 'other-scope')).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CONFLICT' });
});

});

it.skipIf(process.platform !== 'linux' || bindingNotRun !== null)('[requires installation binding] refuses copied identity before direct policy setup publishes policy, bindings or journal', async () => {
  const original = await project(), copied = await project();
  await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: original })).loadOrCreate();
  await mkdir(join(copied, '.deckent'), { mode: 0o700 });
  await cp(join(original, '.deckent/installation-identity'), join(copied, '.deckent/installation-identity'), { recursive: true });
  const bytes = await readFile(join(copied, '.deckent/installation-identity/identity.json'));
  await expect(applyPolicyTemplateInstallation(copied, 'installation')).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
  expect(await readFile(join(copied, '.deckent/installation-identity/identity.json'))).toEqual(bytes);
  for (const name of ['policy.json', 'bindings.json', 'installation', 'project-identity']) {
    await expect(stat(join(copied, '.deckent', name))).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

it.skipIf(process.platform !== 'linux' || bindingNotRun !== null)('[requires installation binding] direct policy setup binds through the configured machine identity source, not the platform one', async () => {
  const root = await project(), source = join(root, 'machine-identity'); await writeFile(source, 'site-policy-template.node-0001\n');
  await mkdir(join(root, '.deckent'), { mode: 0o700 });
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ installation: { machineIdentity: { source } } }), { mode: 0o600 }); clearConfigCache();
  const settings = { machineIdentity: { source } };
  const identity = await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: root }), undefined, undefined, settings).loadOrCreate();
  const path = join(root, '.deckent/installation-identity/identity.json'), bytes = await readFile(path, 'utf8');
  expect(JSON.parse(bytes).binding).toMatchObject({ strength: 'machine', source: 'configured' });
  // Without the configured settings the policy write path would compare against the platform identity (or a weak binding) and stop as RELOCATED.
  await expect(applyPolicyTemplateInstallation(root, 'installation')).resolves.toMatchObject({ status: 'installed' });
  expect(await readFile(path, 'utf8')).toBe(bytes);
  expect(JSON.parse(bytes).installationId).toBe(identity.installationId);
  clearConfigCache();
});


it.skipIf(process.platform === 'win32')('CLI previews exactly the v11 + v12 + v13 delta for v10, applies it on the previewed revision and preserves bindings', async () => {
  const root = await project(); await applyPolicyTemplateInstallation(root, 'installation');
  const path = join(root, '.deckent/policy.json'), bindingPath = join(root, '.deckent/bindings.json');
  const current = firstRunPolicyTemplate({ scopeId: 'installation', principal: readLocalOsIdentity(), ...FIRST_RUN_TOOL_NAMES }).policy as { grants: { id: string }[] };
  const ids = ['first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', 'first-run-scope-inspect', 'first-run-service-shutdown', ...V13];
  const older = { ...current, revision: 'first-run-template-v10', grants: current.grants.filter(rule => !ids.includes(rule.id)) };
  await writeFile(path, JSON.stringify(older), { mode: 0o600 });
  const oldBindings = { ...firstRunPolicyTemplate({ scopeId: 'installation', principal: readLocalOsIdentity(), ...FIRST_RUN_TOOL_NAMES }).bindings, revision: 'first-run-template-v10-bindings' };
  await writeFile(bindingPath, JSON.stringify(oldBindings), { mode: 0o600 });
  const before = await readFile(path, 'utf8'), bindings = await readFile(bindingPath, 'utf8');
  const output: string[] = [], errors: string[] = [];
  const ctx = { root, initialize() {}, upgradePolicyTemplateInstallation: (root: string, scope: string, apply: boolean, expect?: string) => upgradePolicyTemplateInstallation(root, scope, apply, expect), stdout: { write(value: string) { output.push(value); } },
    stderr: { write(value: string) { errors.push(value); } } };
  for (const locale of ['en', 'tr']) {
    output.length = 0;
    expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--preview', '--lang', locale], ctx)).toBe(0);
    for (const id of ids) expect(output.join('')).toContain(id);
    expect(output.join('')).toMatch(/--expect 'first-run-template-v10~[a-f0-9]{12}'/u);
    expect(await readFile(path, 'utf8')).toBe(before);
  }
  const token = /--expect '(first-run-template-v10~[a-f0-9]{12})'/u.exec(output.join(''))?.[1];
  expect(token).toBeDefined();
  output.length = 0;
  // Negative (Astra 2596): the bare policy revision binds no service identity, so nothing is written.
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--apply', '--expect', 'first-run-template-v10', '--json'], ctx)).toBe(1);
  expect(JSON.parse(output.join(''))).toMatchObject({ status: 'conflict', reason: 'service-identity-unbound', rules: [] });
  expect(await readFile(path, 'utf8')).toBe(before);
  output.length = 0;
  expect(await main(['init', 'policy', '--scope', 'installation', '--upgrade', '--apply', '--expect', token!, '--json'], ctx)).toBe(0);
  expect(JSON.parse(output.join(''))).toMatchObject({ status: 'upgraded', template: { to: 20 } });
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ ...current, revision: expect.stringMatching(/^a-/u), grants: [...current.grants, ...firstRunExecutionRules([], readLocalOsIdentity(), ['installation']).wanted] }); expect(await readFile(bindingPath, 'utf8')).toBe(bindings);
  expect(errors).toEqual([]);
});

it.skipIf(process.platform === 'win32')('explains a bindings-only permission change and retains the generic refusal for external drift', async () => {
  const root = await project(), scopeId = 'w05', options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } };
  const paths = ['installation/journal.json', 'policy.json', 'bindings.json', 'config.json'].map(path => join(root, '.deckent', path));
  const snapshot = () => Promise.all(paths.map(path => readFile(path, 'utf8')));
  await applyPolicyTemplateInstallation(root, scopeId, options);
  const initial = await snapshot();
  const context = await loadConfiguredScopeContext(root, scopeId, options, 'write');
  const changed = await withScopeAudit(context, audit => new PermissionModeApplication(contextPolicySource(context), event => { audit.record(event); }, Date.now)
    .set(context.principal, { schemaVersion: 1, scopeId, mode: 'standart', askEdits: true, expectedRevision: context.document.revision }));
  expect(changed).toMatchObject({ changed: true, mode: 'standart', askEdits: true });
  const before = await snapshot();
  expect(before.map((bytes, index) => bytes === initial[index])).toEqual([true, true, false, true]);
  await expect(applyPolicyTemplateInstallation(root, scopeId, options)).rejects.toMatchObject({
    code: 'INSTALLATION_PUBLICATION_CHANGED', reason: 'governed-policy-advanced',
  });
  expect(await snapshot()).toEqual(before);

  const drift = `${before[2]}\n`;
  await writeFile(paths[2]!, drift);
  await expect(applyPolicyTemplateInstallation(root, scopeId, options)).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED', reason: undefined });
  expect(await snapshot()).toEqual([before[0], before[1], drift, before[3]]);

  await writeFile(paths[2]!, before[2]!);
  const reformatted = `${JSON.stringify(policyFileSchema.parse(JSON.parse(before[1]!)), null, 2)}\n`;
  expect(reformatted).not.toBe(before[1]);
  await writeFile(paths[1]!, reformatted);
  await expect(applyPolicyTemplateInstallation(root, scopeId, options)).rejects.toMatchObject({ code: 'INSTALLATION_PUBLICATION_CHANGED', reason: undefined });
  expect(await snapshot()).toEqual([before[0], reformatted, before[2], before[3]]);
});

it.skipIf(process.platform === 'win32')('explains why plain init policy cannot replay after witnessed starting permissions and preserves the committed publication', async () => {
  const root = await project(), scopeId = 'w05', global = join(root, 'global');
  vi.stubEnv('DECKENT_GLOBAL_HOME', global);
  vi.stubEnv('AI_AGENT', '1');
  try {
    const options = { env: { DECKENT_GLOBAL_HOME: global } }, witness = { attest: async () => true };
    const setup = configuredSetup({}, { attest: async () => false });
    const policyStage: SetupStage = { id: 'core:policy', namespace: 'core', title: 'setup.stage.policy', phase: 'install', state: 'ready',
      reason: { code: 'setup.reason.policyFresh', params: {} }, operation: { id: 'installation.policy-template', version: 1, input: { scopeId } },
      question: null, default: true, cli: null, autoEligible: true };
    expect(await setup.applySetupStage(root, policyStage, { ...options, scopeId })).toMatchObject({ status: 'applied' });
    const run = async (action: '--apply' | '--preview', locale: 'en' | 'tr', json = true) => {
      let stdout = '', stderr = '';
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root);
      const output = vi.spyOn(process.stdout, 'write').mockImplementation(value => { stdout += String(value); return true; });
      const errors = vi.spyOn(process.stderr, 'write').mockImplementation(value => { stderr += String(value); return true; });
      try {
        const exit = await cliMain(['init', 'policy', '--scope', scopeId, action, ...(json ? ['--json'] : []), '--lang', locale]);
        return { exit, stdout, stderr };
      } finally {
        errors.mockRestore(); output.mockRestore(); cwd.mockRestore();
      }
    };
    const resources = ['installation/journal.json', 'policy.json', 'bindings.json', 'config.json'];
    const snapshot = () => Promise.all(resources.map(path => readFile(join(root, '.deckent', path), 'utf8')));
    const initial = await snapshot();
    const replay = await run('--apply', 'en');
    expect(replay.exit).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({ status: 'replayed' });
    expect((await snapshot()).every((bytes, i) => bytes === initial[i])).toBe(true);
    vi.stubEnv('AI_AGENT', undefined);
    const permission = await observeSetupPermissions(root, scopeId, options);
    expect(permission).toMatchObject({ state: 'needs-profile', mode: 'full-auto' });
    await applySetupPermissions(root, scopeId, permission.digest, options, witness);
    expect(await observeSetupPermissions(root, scopeId, options)).toMatchObject({ state: 'applied', effectiveMode: 'full-auto' });

    const before = await snapshot();
    const journal = JSON.parse(before[0]!) as { phase: string; planDigest: string; resources: { resource: string; targetDigest: string; state: string }[] };
    expect(journal.phase).toBe('committed');
    expect(journal.resources.every(resource => resource.state === 'published')).toBe(true);
    expect(before.map((bytes, i) => bytes === initial[i])).toEqual([true, false, false, true]);
    const policyTarget = journal.resources.find(resource => resource.resource === 'policy')!;
    expect(policyTarget.targetDigest === sha256(initial[1]!)).toBe(true);
    expect(policyTarget.targetDigest === sha256(before[1]!)).toBe(false);
    const preview = await run('--preview', 'en');
    expect(preview.exit).toBe(0);
    expect(JSON.parse(preview.stdout).planDigest === journal.planDigest).toBe(true);
    const english = await run('--apply', 'en');
    vi.stubEnv('AI_AGENT', '1');
    const turkish = await run('--apply', 'tr');
    expect(english.exit).toBe(78);
    expect(turkish.exit).toBe(78);
    expect(english.stdout).toBe(''); expect(turkish.stdout).toBe('');
    expect((await snapshot()).every((bytes, i) => bytes === before[i])).toBe(true);
    expect(JSON.parse(english.stderr)).toEqual({ code: 'INSTALLATION_PUBLICATION_CHANGED',
      message: 'After setup, deckent recorded approved changes to the installed policy. The initial template was not reapplied. Run `deckent policy status --scope <id>` to inspect the current policy.' });
    expect(JSON.parse(turkish.stderr)).toEqual({ code: 'INSTALLATION_PUBLICATION_CHANGED',
      message: 'Kurulumdan sonra deckent politikada yapılan onaylı değişiklikleri kaydetti. İlk kurulum şablonu yeniden uygulanmadı. Geçerli politikayı görmek için `deckent policy status --scope <id>` komutunu kullanın.' });
    vi.stubEnv('AI_AGENT', undefined);
    for (const [locale, expected] of [['en', english], ['tr', turkish]] as const) {
      const plain = await run('--apply', locale, false);
      expect(plain).toMatchObject({ exit: 78, stdout: '' });
      expect(plain.stderr).toContain(JSON.parse(expected.stderr).message);
    }
    vi.stubEnv('AI_AGENT', '1');
    expect(await setup.applySetupStage(root, policyStage, { ...options, scopeId })).toEqual({
      stage: 'core:policy', operation: 'installation.policy-template', status: 'refused',
      code: 'INSTALLATION_PUBLICATION_CHANGED', reason: 'governed-policy-advanced',
    });
    expect(await snapshot()).toEqual(before);

    // Even where an earlier governed write exists, a later external edit must use the general refusal.
    const drift = `${before[1]}\n`;
    await writeFile(join(root, '.deckent/policy.json'), drift);
    const external = await run('--apply', 'en');
    expect(external.exit).toBe(78);
    expect(JSON.parse(external.stderr)).toEqual({ code: 'INSTALLATION_PUBLICATION_CHANGED',
      message: 'Installation evidence or published state changed; completion was not accepted.' });
    expect(await setup.applySetupStage(root, policyStage, { ...options, scopeId })).toEqual({
      stage: 'core:policy', operation: 'installation.policy-template', status: 'refused', code: 'INSTALLATION_PUBLICATION_CHANGED',
    });
    expect((await snapshot()).every((bytes, i) => bytes === (i === 1 ? drift : before[i]))).toBe(true);
  } finally {
    vi.unstubAllEnvs(); clearConfigCache();
  }
});
