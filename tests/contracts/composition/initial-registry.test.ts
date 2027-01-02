import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeNativeCodingRegistry, configureNativeCodingTemplate, addNativeCodingProfile } from '#composition/core/native-coding/index.js';
import { observeSetupPermissions, applySetupPermissions, configuredSetup } from '#composition/core/setup/index.js';
import { applyPolicyTemplateInstallation, openOwnPermissionMode, inspectPolicyTemplate } from '#composition/core/installation/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { clearConfigCache, loadConfig } from '#platform/index.js';
import { withLocalPrincipalChannel } from '#adapters/index.js';
import { listIdentityProfiles } from '#composition/core/identity-profile/index.js';
import { setupInitCommand, createSetupController } from '#surfaces/core/setup/index.js';
import { executionRegistrySchema } from '#domain/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { agentsCommand, type FirstPackageState } from '#surfaces/core/cli-agents/index.js';
import { resolve } from 'node:path';
import { cliInPty } from '../support/delivery-queue-fixture.js';
import { inPty } from '../support/pty-steps.js';
import { nativeClaudeWorkers } from '../support/native-claude-worker.js';
import { personMarkersUnset, unsetRunnerMarkers } from '../support/person-env.js';

const roots: string[] = [];
/** alpha.55.1: an apply writes the protected `admission` root, so these cases run as the witnessed person at a terminal. */
const person = { witness: { attest: async () => true } };
/** alpha.55.1: `init registry --apply` writes the protected `admission` root — refused off a person's terminal (a pipe, `--json`), applied on one,
 * whose text output is the heading and a one-line summary (the record: `--preview --json`). */
const onTerminal = <T extends object>(context: T, write: (text: string) => void) => ({ ...context, stdin: { isTTY: true }, stdout: { isTTY: true, columns: 120, write } });
const refusedOffTerminal = async (path: string, run: () => Promise<number>, stderr: () => string) => {
  const before = await readFile(path, 'utf8'); expect(await run()).not.toBe(0); expect(stderr()).toContain('AUTHORITY_WITNESS_REQUIRED'); expect(await readFile(path, 'utf8')).toBe(before);
};
beforeEach(unsetRunnerMarkers); // M1: an in-process person journey: the runner's own markers are not this person's
afterEach(async () => { vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const docker = { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 268435456, cpus: 1, pids: 64,
  logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
const request = { schemaVersion: 1, scopeId: 's', provider: 'codex', kind: 'feature', poolId: 'customer', executionSlots: 3,
  inFlightSlots: 5, discovery: 'repository', apply: false };
const detected = { detect: async () => 'codex-cli 0.159.2' };
type TestConfig = Record<string, unknown> & { execution?: { docker?: typeof docker; git: { gitExecutable: string; timeoutMs: number } } };
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'initial-registry-')); roots.push(root);
  await applyPolicyTemplateInstallation(root, 's');
  const path = join(root, '.deckent/config.json'), options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } };
  const mutate = async (edit: (config: TestConfig) => void) => { const config = JSON.parse(await readFile(path, 'utf8')) as TestConfig; edit(config); await writeFile(path, JSON.stringify(config)); clearConfigCache(); };
  await mutate(config => { config.execution = { docker, git: { gitExecutable: 'git', timeoutMs: 5000 } }; });
  const config = await loadConfig(root, options), policyPath = join(config.productLayout.root, 'policy.json');
  const auditCount = () => { const db = new DatabaseSync(join(config.productLayout.root, 'state/ledger.db'), { readOnly: true });
    try { return Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!['n']); } finally { db.close(); } };
  const files = async () => (await readdir(join(root, '.deckent'))).sort();
  return { root, path, options, mutate, policyPath, auditCount, files };
}

// Native Windows has no POSIX installer principal; adapter refusal tests remain active on every platform.
describe.skipIf(process.platform === 'win32')('first registry with POSIX installer custody (Windows: verify-not-run, use WSL2)', () => {
it('U4C: an explicit image adds a second provider by preview/CAS while preserving existing registry contents and refusing stale/witnessless writes', async () => {
  const f = await setup(), untouched = await readFile(f.path, 'utf8');
  // Owner 2026-11-08: a Claude Docker registry is refused typed with the tokenless next step, before any write.
  await expect(initializeNativeCodingRegistry(f.root, { ...request, provider: 'claude', apply: false }, f.options, { detect: async () => '2.1.285 (Claude Code)', ...person }))
    .rejects.toMatchObject({ code: 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE', message: expect.stringContaining('deckent coding template --connection') });
  expect(await readFile(f.path, 'utf8')).toBe(untouched);
  const first = await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person });
  const next = { provider: 'codex', kind: 'codex-coding', image: `sha256:${'b'.repeat(64)}`, apply: false };
  const deps = { ...person, detect: async (_provider: string, settings: typeof docker) => { expect(settings.imageId).toBe(next.image); return 'codex-cli 0.163.0'; } };
  const before = await readFile(f.path, 'utf8'), audits = f.auditCount();
  const preview = await addNativeCodingProfile(f.root, next, f.options, deps);
  expect(preview.registry.profiles[0]).toEqual(first.profile); expect(preview.registry.kinds[0]).toEqual(first.kind);
  expect(preview.profile.parameters).toMatchObject({ docker: { imageId: next.image }, invocation: { provider: 'codex' } });
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(f.auditCount()).toBe(audits);
  await expect(addNativeCodingProfile(f.root, { ...next, apply: true, digest: preview.digest, expect: preview.expect }, f.options, { ...deps, witness: { attest: async () => false } })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  await expect(addNativeCodingProfile(f.root, { ...next, apply: true, digest: 'f'.repeat(64), expect: preview.expect }, f.options, deps)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  const applied = await addNativeCodingProfile(f.root, { ...next, apply: true, digest: preview.digest, expect: preview.expect }, f.options, deps);
  expect(applied.status).toBe('applied'); expect(applied.registry.profiles).toHaveLength(2); expect(applied.registry.evaluators).toEqual(first.registry.evaluators);
  expect(f.auditCount()).toBe(audits + 1);
  await expect(addNativeCodingProfile(f.root, { ...next, apply: true, digest: preview.digest, expect: preview.expect }, f.options, deps)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
});

it('U4C: witnessed profile defaults resume a partially opened grant and persist the mode through the U5 owner with stale/AI refusals', async () => {
  const f = await setup();
  const principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options);
  await createConfiguredConfigApplication(f.root, f.options, undefined, person.witness).set({ keyPath: 'identity.profile', value: { id: 'core:solo', version: 1 }, layer: 'global', principal, scopeId: 's', commandId: 'choose-profile' });
  const seen = await observeSetupPermissions(f.root, 's', f.options), before = await readFile(f.policyPath, 'utf8');
  expect(seen).toMatchObject({ state: 'needs-confirmation', mode: 'full-auto' });
  await expect(applySetupPermissions(f.root, 's', seen.digest, f.options, { attest: async () => false })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  await expect(applySetupPermissions(f.root, 's', 'f'.repeat(64), f.options, person.witness)).rejects.toMatchObject({ code: 'PERMISSION_MODE_CONFLICT' });
  expect(await readFile(f.policyPath, 'utf8')).toBe(before);
  const audits = f.auditCount();
  await openOwnPermissionMode(f.root, { scopeId: 's', mode: 'full-auto', confirm: async () => true }, f.options, undefined, person.witness);
  const interrupted = await observeSetupPermissions(f.root, 's', f.options); expect(interrupted.state).toBe('needs-confirmation');
  await applySetupPermissions(f.root, 's', interrupted.digest, f.options, person.witness);
  expect(f.auditCount()).toBe(audits + 2);
  expect(await observeSetupPermissions(f.root, 's', f.options)).toMatchObject({ state: 'applied' });
  // M1 round 3: with the start mode's grant already open nothing is opened, so a marked process goes on as before (profile, `current` grant, mode; no rule added).
  const open = await setup(); await openOwnPermissionMode(open.root, { scopeId: 's', mode: 'full-auto', confirm: async () => true }, open.options, undefined, person.witness);
  const opened = await observeSetupPermissions(open.root, 's', open.options), grants = await readFile(open.policyPath, 'utf8');
  expect(opened).toMatchObject({ state: 'needs-profile', preserveMode: false, mode: 'full-auto' });
  await applySetupPermissions(open.root, 's', opened.digest, { env: { ...open.options.env, AI_AGENT: '1' } }, person.witness);
  expect([await readFile(open.policyPath, 'utf8'), await observeSetupPermissions(open.root, 's', open.options)]).toMatchObject([grants, { state: 'applied', effectiveMode: 'full-auto', selectedProfile: { id: 'core:solo' } }]);
});
it('U4E G2: real headless init leaves authority pending; the first witnessed carrier saves the profile, resumes only the mode after a post-grant crash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'setup-permission-headless-')); roots.push(root);
  const options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global'), LANG: 'en_US.UTF-8', PATH: '' } };
  const host = { listIdentityProfiles, inspectPolicyTemplate }, setup = configuredSetup(host, person.witness);
  let output = '';
  await setupInitCommand(['init', '--yes', '--scope', 's', '--json'], { ...host, ...setup, root, env: options.env,
    stdout: { write(text: string) { output += text; } } });
  expect(JSON.parse(output)).toMatchObject({ authority: { status: 'authority-pending' } });
  for (const [locale, pending] of [['en', 'Authority pending'], ['tr', 'Yetki onayı bekliyor']]) {
    output = '';
    await setupInitCommand(['init', '--scope', 's', '--lang', locale!], { ...host, ...setup, root, env: options.env,
      stdout: { write(text: string) { output += text; } } });
    expect(output).toContain(pending); expect(output).toContain('deckent terminal');
  }
  const missing = await observeSetupPermissions(root, 's', options);
  expect(missing).toMatchObject({ state: 'needs-profile', currentMode: 'standart', effectiveMode: 'standart', mode: 'full-auto', selectedProfile: { id: 'core:solo', version: 1 } });
  expect((await loadConfig(root, options))['identity']).toBeUndefined();
  const policyPath = join(root, '.deckent/policy.json'), bytes = await readFile(policyPath, 'utf8');
  // M1 round 2: the profile's start mode (full-auto) is a closed mode: a marked process is refused before the global profile or its audit record is written.
  const audits = () => { const db = new DatabaseSync(join(root, '.deckent/state/ledger.db'), { readOnly: true });
    try { return Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!['n']); } finally { db.close(); } }, auditsBefore = audits();
  await expect(applySetupPermissions(root, 's', missing.digest, { env: { ...options.env, AI_AGENT: '1' } }, person.witness)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  clearConfigCache(); expect([(await loadConfig(root, options))['identity'], audits(), await readFile(policyPath, 'utf8')]).toEqual([undefined, auditsBefore, bytes]);
  await expect(applySetupPermissions(root, 's', missing.digest, options, { attest: async () => false })).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  await expect(withLocalPrincipalChannel('mcp', () => applySetupPermissions(root, 's', missing.digest, options, person.witness))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect(await readFile(policyPath, 'utf8')).toBe(bytes);
  const interrupted = { attest: async () => !JSON.parse(await readFile(policyPath, 'utf8')).grants.some((row: { id: string }) => row.id === 'installer-permission-mode-full-auto') };
  await expect(applySetupPermissions(root, 's', missing.digest, options, interrupted)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  const next = await observeSetupPermissions(root, 's', options);
  expect(next).toMatchObject({ state: 'needs-confirmation', currentMode: 'standart', mode: 'full-auto' });
  const policyAfterGrant = await readFile(policyPath, 'utf8'), globalAfterProfile = await readFile(join(root, 'global/config.json'), 'utf8');
  const db = new DatabaseSync(join(root, '.deckent/state/ledger.db'), { readOnly: true });
  try {
    const count = () => Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!['n']), before = count();
    await applySetupPermissions(root, 's', next.digest, options, person.witness);
    expect(count()).toBe(before + 1);
    expect(await readFile(policyPath, 'utf8')).toBe(policyAfterGrant); expect(await readFile(join(root, 'global/config.json'), 'utf8')).toBe(globalAfterProfile);
    expect(await observeSetupPermissions(root, 's', options)).toMatchObject({ state: 'applied', effectiveMode: 'full-auto' });
    const settled = await observeSetupPermissions(root, 's', options);
    await applySetupPermissions(root, 's', settled.digest, options, person.witness); expect(count()).toBe(before + 1);
  } finally { db.close(); }
});
it('U4E G2: the install controller previews and confirms full-auto through the same carrier; a later explicit standart choice stays preserved', async () => {
  const f = await setup(), host = { listIdentityProfiles, inspectPolicyTemplate }, wired = configuredSetup(host, person.witness);
  await f.mutate(config => { config.language = 'en'; });
  const context = { ...host, ...wired, root: f.root, env: f.options.env };
  const observed = await wired.observeSetup(f.root, { ...f.options, person: true });
  const controller = createSetupController({ context, root: f.root, locale: 'en', observed, flags: { json: false, yes: false } });
  // Owner 250: the profile and its starting permissions are two lines of one Apply card; each goes through its own owner.
  await controller.step('core:solo');
  expect(controller.model().rows.join('\n')).toContain('• Starting permissions: Solo starts in full auto in scope s');
  expect(controller.model().options.find(row => row.id === 'apply')?.label).toBe('Apply these choices');
  const sealed = () => { const db = new DatabaseSync(join(f.root, '.deckent/state/ledger.db'), { readOnly: true });
    try { return db.prepare('SELECT kind, record FROM audit_events ORDER BY sequence').all().map(row => ({ kind: String(row['kind']), subject: JSON.parse(String(row['record'])).event.subject })); } finally { db.close(); } };
  const before = sealed().length;
  await controller.step('apply');
  // REVISE 4019 d2: each line the Apply settled has its own sealed audit record (the profile's config change; the start mode's grant and mode change).
  expect(controller.outcome().results.map(result => [result.stage, result.status])).toEqual([['core:profile', 'applied'], ['permissions:start-mode', 'applied']]);
  expect(sealed().slice(before)).toEqual([{ kind: 'config-change', subject: expect.objectContaining({ action: 'set', layer: 'global', keyPath: 'identity.profile' }) },
    { kind: 'authority-change', subject: expect.objectContaining({ counts: expect.objectContaining({ grantsAdded: 1 }) }) },
    { kind: 'permission-mode-change', subject: expect.objectContaining({ requested: 'full-auto', previous: 'standart', decision: expect.objectContaining({ effect: 'allow' }) }) }]);
  const applied = await observeSetupPermissions(f.root, 's', f.options);
  expect(applied).toMatchObject({ state: 'applied', effectiveMode: 'full-auto' });
  const principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options);
  const { PermissionModeApplication, AuditApplication } = await import('#engine/index.js');
  const { openSqliteAuditStore, openLocalIntegrityAuthority } = await import('#adapters/index.js');
  const { createLayoutPolicySource } = await import('#composition/core/policy/index.js');
  const config = await loadConfig(f.root, f.options), audit = await openSqliteAuditStore(join(config.productLayout.root, 'state/ledger.db'), config.storage.sqlite, 'forbid');
  try {
    const recorder = new AuditApplication(audit, await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile));
    await new PermissionModeApplication(createLayoutPolicySource(config.productLayout, process.getuid!(), config.inspection.policyMaxBytes), event => { recorder.record(event); }, Date.now)
      .set(principal, { schemaVersion: 1, scopeId: 's', mode: 'standart', expectedRevision: applied.revision });
    const preserved = await observeSetupPermissions(f.root, 's', f.options);
    expect(preserved).toMatchObject({ state: 'applied', preserveMode: true, mode: 'standart', effectiveMode: 'standart' });
    await applySetupPermissions(f.root, 's', preserved.digest, f.options, person.witness);
    expect(await observeSetupPermissions(f.root, 's', f.options)).toMatchObject({ mode: 'standart' });
  } finally { audit.close(); }
});
it('U4E G2: an explicit no-op standart decision is preserved; a selected custom profile without defaults is not-applicable and never replaced', async () => {
  const f = await setup(), principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options);
  const config = await loadConfig(f.root, f.options);
  const { PermissionModeApplication, AuditApplication } = await import('#engine/index.js');
  const { openSqliteAuditStore, openLocalIntegrityAuthority } = await import('#adapters/index.js');
  const { createLayoutPolicySource } = await import('#composition/core/policy/index.js');
  const source = createLayoutPolicySource(config.productLayout, process.getuid!(), config.inspection.policyMaxBytes);
  const store = await openSqliteAuditStore(join(config.productLayout.root, 'state/ledger.db'), config.storage.sqlite, 'forbid');
  try {
    const initial = await observeSetupPermissions(f.root, 's', f.options), bindings = await readFile(join(config.productLayout.root, 'bindings.json'), 'utf8');
    expect(initial).toMatchObject({ state: 'needs-profile', preserveMode: false });
    const audit = new AuditApplication(store, await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, true));
    await new PermissionModeApplication(source, event => { audit.record(event); }, Date.now)
      .set(principal, { schemaVersion: 1, scopeId: 's', mode: 'standart', expectedRevision: initial.revision });
    expect(await readFile(join(config.productLayout.root, 'bindings.json'), 'utf8')).toBe(bindings);
    const missing = await observeSetupPermissions(f.root, 's', f.options);
    expect(missing).toMatchObject({ state: 'needs-profile', preserveMode: true, mode: 'standart' });
    await applySetupPermissions(f.root, 's', missing.digest, f.options, person.witness);
    expect(await observeSetupPermissions(f.root, 's', f.options)).toMatchObject({ state: 'applied', effectiveMode: 'standart' });
    await createConfiguredConfigApplication(f.root, f.options, undefined, person.witness).set({ keyPath: 'identity.profile', value: { id: 'core:custom', version: 1 }, layer: 'global', principal, scopeId: 's', commandId: 'custom-profile' });
    const custom = await observeSetupPermissions(f.root, 's', f.options), before = await readFile(join(f.root, 'global/config.json'), 'utf8');
    expect(custom).toMatchObject({ state: 'not-applicable', profile: 'core:custom', effectiveMode: 'standart' });
    await applySetupPermissions(f.root, 's', custom.digest, f.options, person.witness);
    expect(await readFile(join(f.root, 'global/config.json'), 'utf8')).toBe(before);
  } finally { store.close(); }
});
it('fresh policy → preview is read-only → apply writes a versioned registry once → template works without a prepared seed', async () => {
  const f = await setup(), before = await readFile(f.path, 'utf8'), files = await f.files(), audits = f.auditCount();
  const preview = await initializeNativeCodingRegistry(f.root, request, f.options, { ...detected, ...person });
  expect(preview.status).toBe('preview'); expect(executionRegistrySchema.parse(preview.registry).profiles).toEqual([preview.profile]);
  expect(preview.profile).toMatchObject({ version: 1, adapter: { id: 'native-coding-template', version: 1 },
    parameters: { invocation: { provider: 'codex', cliVersion: 'codex-cli 0.159.2', discovery: { mode: 'repository' } } } });
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(await f.files()).toEqual(files); expect(f.auditCount()).toBe(audits);
  const applied = await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person });
  expect(applied.registry).toEqual(preview.registry); expect(applied.write).toMatchObject({ keyPath: 'admission', beforeDigest: preview.expect });
  expect(f.auditCount()).toBe(audits + 1);
  const stored = await loadConfig(f.root, f.options);
  expect(stored.admission).toMatchObject({ registry: preview.registry, poolId: 'customer', executionSlots: 3, inFlightSlots: 5 });
  const bytes = await readFile(f.path, 'utf8'), afterFiles = await f.files();
  // I-S6: an equal existing registry is `current` (preview and apply), without a new probe or any write.
  const noProbe = { detect: async () => { throw new Error('must not probe existing registry'); } };
  for (const apply of [true, false]) expect(await initializeNativeCodingRegistry(f.root, { ...request, apply }, f.options, { ...noProbe, ...person }))
    .toMatchObject({ status: 'current', write: null, registry: preview.registry, profile: preview.profile, kind: preview.kind });
  expect(await readFile(f.path, 'utf8')).toBe(bytes); expect(await f.files()).toEqual(afterFiles); expect(f.auditCount()).toBe(audits + 1);
  // A different request against the existing registry is still refused before any write.
  for (const change of [{ executionSlots: 4 }, { kind: 'review' }, { discovery: 'disabled' }]) await expect(initializeNativeCodingRegistry(f.root, { ...request, ...change, apply: true }, f.options, { ...noProbe, ...person }))
    .rejects.toMatchObject({ code: 'INITIAL_REGISTRY_EXISTS' });
  expect(await readFile(f.path, 'utf8')).toBe(bytes); expect(await f.files()).toEqual(afterFiles); expect(f.auditCount()).toBe(audits + 1);
  expect((await configureNativeCodingTemplate(f.root, { provider: 'codex', kind: 'feature', apply: true }, f.options, person)).status).toBe('unchanged');
  const next = await configureNativeCodingTemplate(f.root, { provider: 'codex', kind: 'review', apply: true }, f.options, person);
  expect(next.registry.kinds.map(entry => entry.kind)).toEqual(['feature', 'review']); expect(next.registry.profiles).toHaveLength(1);
  // The registry has grown beyond the first one: no longer `current`, refused before any write.
  const grown = await readFile(f.path, 'utf8');
  await expect(initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...noProbe, ...person })).rejects.toMatchObject({ code: 'INITIAL_REGISTRY_EXISTS' });
  expect(await readFile(f.path, 'utf8')).toBe(grown);
});

it('execution defaults: only the machine-specific values are authored (no limits JSON) and the first registry uses the registry defaults', async () => {
  const f = await setup();
  await f.mutate(config => { config.execution = { docker: { executable: docker.executable, imageId: docker.imageId }, git: { gitExecutable: 'git' } } as TestConfig['execution']; });
  const effective = (await loadConfig(f.root, f.options)).execution!;
  expect(effective.docker).toEqual({ executable: docker.executable, imageId: docker.imageId, memoryBytes: 2147483648, pids: 512, cpus: 1, logMaxSizeKiB: 2048,
    logMaxFiles: 2, tmpBytes: 1073741824, deadlineMs: 1200000, controlTimeoutMs: 15000, outputBytes: 1048576 });
  expect(effective.git).toMatchObject({ gitExecutable: 'git', timeoutMs: 180000, outputBytes: 4194304 });
  const applied = await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person });
  expect(applied.status).toBe('applied'); expect(JSON.stringify(applied.profile)).toContain('"memoryBytes":2147483648');
  expect((await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person })).status).toBe('current');
  // An operator override still wins, and an invalid override is refused by the schema.
  await f.mutate(config => { config.execution!.docker = { ...config.execution!.docker!, pids: 64 }; });
  expect((await loadConfig(f.root, f.options)).execution!.docker.pids).toBe(64);
  await f.mutate(config => { config.execution!.docker = { ...config.execution!.docker!, pids: 0 }; });
  await expect(loadConfig(f.root, f.options)).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: 'execution.docker.pids' })]) });
});

it('named limit: one leaf on an absent execution is refused before any write; the three machine values go in one write', async () => {
  const f = await setup();
  await f.mutate(config => { delete config.execution; });
  const before = await readFile(f.path, 'utf8'), audits = f.auditCount(), principal = await resolveConfiguredConfigPrincipal(f.root, 's', f.options);
  const set = (keyPath: string, value: unknown) => createConfiguredConfigApplication(f.root, f.options).set({ keyPath, value, layer: 'project', principal, scopeId: 's', commandId: `c-${keyPath}` });
  await expect(set('execution.docker.executable', '/usr/bin/docker')).rejects.toMatchObject({ code: 'CONFIG_VALIDATION' });
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(f.auditCount()).toBe(audits);
  await set('execution', { docker: { executable: '/usr/bin/docker', imageId: docker.imageId }, git: { gitExecutable: '/usr/bin/git' } });
  expect((await loadConfig(f.root, f.options)).execution!.docker).toMatchObject({ executable: '/usr/bin/docker', memoryBytes: 2147483648, deadlineMs: 1200000 });
});

it.each(['project', 'global'] as const)('preserves an existing %s registry, including an empty but authored document', async layer => {
  const f = await setup(), admission = { registry: {}, poolId: 'customer', executionSlots: 3, inFlightSlots: 5, ordering: 'input-order' };
  if (layer === 'project') await f.mutate(config => { config.admission = admission; });
  else { await mkdir(join(f.root, 'global')); await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ schema_version: 4, admission })); }
  const before = await readFile(f.path, 'utf8'), files = await f.files(), audits = f.auditCount();
  await expect(initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person })).rejects.toMatchObject({ code: 'INITIAL_REGISTRY_EXISTS' });
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(await f.files()).toEqual(files); expect(f.auditCount()).toBe(audits);
  if (layer === 'global') expect(JSON.parse(await readFile(join(f.root, 'global/config.json'), 'utf8')).admission).toEqual(admission);
});

it('reads real-shaped v3 first-session config without changing it, then uses the existing v4 write migration', async () => {
  const f = await setup();
  await f.mutate(config => { config.schema_version = 3; config.language = 'tr'; config.mode = 'retired-selection'; });
  const before = await readFile(f.path, 'utf8');
  await initializeNativeCodingRegistry(f.root, request, f.options, { ...detected, ...person });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person });
  const after = JSON.parse(await readFile(f.path, 'utf8'));
  expect(after).toMatchObject({ schema_version: 4, language: 'tr', terminal: { scopeId: 's' }, execution: { docker },
    admission: { registry: { schemaVersion: 1, profiles: [{ version: 1, adapter: { id: 'native-coding-template', version: 1 } }] } } });
  expect(after).not.toHaveProperty('mode');
});

it.each([{ scopeId: 'other' }, { executionSlots: 0 }, { provider: 'unknown' }, { discovery: 'unknown' }, { schemaVersion: 2 }, { model: 'alias' }])('refuses invalid input %j before discovery or writes', async change => {
  const f = await setup(), before = await readFile(f.path, 'utf8');
  await expect(initializeNativeCodingRegistry(f.root, { ...request, ...change, apply: true }, f.options, { ...person, detect: async () => { throw new Error('unexpected probe'); } }))
    .rejects.toMatchObject({ code: 'scopeId' in change ? 'INITIAL_REGISTRY_CONFIG_CONFLICT' : 'CODING_TEMPLATE_INPUT_INVALID' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

it('refuses a missing execution image without publication; Cursor now defaults to disabled by checkout shaping (C2)', async () => {
  const f = await setup(), cursor = { detect: async () => '2026.10.01-fixture' };
  const { discovery: _omitted, ...omitted } = request; void _omitted;
  // C1 refused Cursor here (no suppression flag); C2 realises `disabled` by the worker checkout, so the default and the explicit mode agree.
  const preview = await initializeNativeCodingRegistry(f.root, { ...omitted, provider: 'cursor' }, f.options, cursor);
  expect(preview.profile).toMatchObject({ parameters: { invocation: { provider: 'cursor', discovery: { mode: 'disabled' } } } });
  expect((await initializeNativeCodingRegistry(f.root, { ...omitted, provider: 'cursor', discovery: 'disabled' }, f.options, cursor)).profile).toEqual(preview.profile);
  await f.mutate(config => { delete config.execution; });
  await expect(initializeNativeCodingRegistry(f.root, request, f.options, { ...detected, ...person })).rejects.toMatchObject({ code: 'CODING_TEMPLATE_IMAGE_REQUIRED' });
  expect((await loadConfig(f.root, f.options)).admission).toBeNull();
});

it('defaults a new Codex registry to disabled discovery when --discovery is omitted (owner 2026-10-23 Q2)', async () => {
  const f = await setup(), codex = { detect: async () => 'codex-cli 0.163.0' };
  const { discovery: _omitted, ...omitted } = request; void _omitted;
  const preview = await initializeNativeCodingRegistry(f.root, { ...omitted, provider: 'codex' }, f.options, codex);
  expect(preview.profile).toMatchObject({ parameters: { invocation: { provider: 'codex', discovery: { mode: 'disabled' } } } });
  const explicit = await initializeNativeCodingRegistry(f.root, { ...omitted, provider: 'codex', discovery: 'disabled' }, f.options, codex);
  expect(explicit.profile).toEqual(preview.profile);
  const repository = await initializeNativeCodingRegistry(f.root, { ...omitted, provider: 'codex', discovery: 'repository' }, f.options, codex);
  expect(repository.profile.id).not.toBe(preview.profile.id);
});

it.each(['deny', 'require-approval'])('honors config %s without backup or audit writes', async effect => {
  const f = await setup(), policy = JSON.parse(await readFile(f.policyPath, 'utf8'));
  for (const grant of policy.grants) if (grant.resource.kind === 'config') grant.effect = effect;
  await writeFile(f.policyPath, JSON.stringify(policy));
  const before = await readFile(f.path, 'utf8'), files = await f.files(), audits = f.auditCount();
  await expect(initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person })).rejects.toMatchObject({ code: effect === 'deny' ? 'POLICY_DENIED' : 'POLICY_APPROVAL_UNSUPPORTED' });
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(await f.files()).toEqual(files); expect(f.auditCount()).toBe(audits);
});

it.each(['project', 'global-image', 'global-registry'] as const)('refuses %s races and preserves the concurrent edit', async race => {
  const f = await setup(), before = await readFile(f.path, 'utf8'), audits = f.auditCount();
  const beforeWrite = async () => {
    if (race === 'project') return f.mutate(config => { config.language = 'tr'; });
    await writeFile(join(f.root, 'global/config.json'), JSON.stringify(race === 'global-image' ? { execution: { docker: { ...docker, imageId: `sha256:${'b'.repeat(64)}` } } }
      : { admission: { registry: {}, poolId: 'customer', executionSlots: 3, inFlightSlots: 5, ordering: 'input-order' } }));
  };
  // The folder is there from the start: one that appears during the race is refused for itself (global-folder-sign-in.test.ts).
  await mkdir(join(f.root, 'global'));
  if (race === 'global-image') {
    await f.mutate(config => { delete config.execution!.docker; });
    await writeFile(join(f.root, 'global/config.json'), JSON.stringify({ execution: { docker } }));
  }
  const project = race === 'global-image' ? await readFile(f.path, 'utf8') : before;
  const raceHook = race === 'global-image' ? async () => writeFile(join(f.root, 'global/config.json'), JSON.stringify({ execution: { docker: { ...docker, cpus: 2 } } })) : beforeWrite;
  await expect(initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person, beforeWrite: raceHook }))
    .rejects.toMatchObject({ code: race === 'global-registry' ? 'INITIAL_REGISTRY_EXISTS' : 'CONFIG_CONCURRENT_REVISION_HOLD' });
  if (race === 'project') expect(JSON.parse(await readFile(f.path, 'utf8')).language).toBe('tr');
  else expect(await readFile(f.path, 'utf8')).toBe(project);
  expect((await f.files()).filter(name => name.includes('.bak.'))).toEqual([]); expect(f.auditCount()).toBe(audits);
});

it('renders EN/TR through init registry and emits the real preview/apply contract', async () => {
  const f = await setup(); let output = '', error = '';
  const context = { root: f.root, env: f.options.env,
    initializeNativeCodingRegistry: (root: string, input: unknown) => initializeNativeCodingRegistry(root, input, f.options, { ...detected, ...person }),
    stdout: { write(text: string) { output += text; } }, stderr: { write(text: string) { error += text; } } };
  const args = ['init', 'registry', '--scope', 's', '--provider', 'codex', '--kind', 'feature', '--pool', 'customer', '--execution-slots', '3', '--in-flight-slots', '5', '--discovery', 'repository'];
  for (const locale of ['en', 'tr']) {
    output = ''; expect(await main([...args, '--preview', '--lang', locale], context), error).toBe(0);
    expect(output).toContain(locale === 'en' ? 'First registry preview' : 'İlk kayıt önizlemesi'); expect(output).toContain('native-coding-template');
  }
  for (const flags of [[], ['--preview', '--apply'], ['--apply', '--apply'], ['--preview', '--model', 'alias'], ['--preview', '--pool', 'x']]) {
    output = ''; expect(await main([...args, ...flags], context)).toBe(2); expect(output).toBe('');
  }
  const terminal = onTerminal(context, text => { output += text; }); await refusedOffTerminal(f.path, () => main([...args, '--apply', '--json'], context), () => error);
  // Acceptance walk A3 (E13): `--apply` runs only on a person's terminal, which gets the short summary; the record stays with `--preview --json`.
  for (const said of ['First admission registry created.', 'already exists and matches this request; nothing was written']) { output = ''; expect(await main([...args, '--apply'], terminal), error).toBe(0);
    expect(output).toContain(said); expect(output).toContain('Work kind feature on profile native-coding-template'); expect(output).not.toContain('"registry"'); }
  // I-S6 J1 delta: a person sees "already exists, nothing written" for `current`, never "created".
  for (const [locale, said, never] of [['en', 'already exists and matches this request', 'registry created'], ['tr', 'zaten var ve bu istekle aynı', 'kabul kaydı oluşturuldu']] as const) {
    output = ''; expect(await main([...args, '--apply', '--lang', locale], terminal), error).toBe(0); expect(output).toContain(said); expect(output).not.toContain(never);
    expect(output).toContain('deckent init pool --scope s --preview'); expect(output).not.toContain('<id>'); // acceptance walk A3 (E8): the real scope
  }
  // A pool that is already set up is said (read-only pool preview), never offered again.
  const pooled = { ...terminal, installConfiguredExecutionPool: async (_root: string, scopeId: string, apply: boolean) => {
    expect([scopeId, apply]).toEqual(['s', false]); return { schemaVersion: 1, scopeId, status: 'current', configured: { poolId: 'customer', capacity: { executionSlots: 3, inFlightSlots: 5 } } }; } };
  output = ''; expect(await main([...args, '--apply', '--lang', 'en'], pooled), error).toBe(0);
  expect(output).toContain('Pool customer is already configured: execution slots 3, in-flight slots 5.'); expect(output).not.toContain('deckent init pool');
  for (const caller of [context, { ...terminal, env: { ...context.env, AI_AGENT: '1' } }]) {
    error = '';
    await refusedOffTerminal(f.path, () => main(['coding', 'template', '--approve-verification'], caller), () => error);
  }
  // Acceptance walk A3 (E13): a person's terminal (stdout a TTY) gets a short summary instead of the record; --json keeps the record on a TTY too.
  const tty = { ...pooled, stdout: { isTTY: true, write(text: string) { output += text; } } };
  output = ''; expect(await main([...args, '--apply', '--lang', 'en'], tty), error).toBe(0);
  expect(output).toContain('Work kind feature on profile native-coding-template'); expect(output).not.toContain('"registry"');
  output = ''; expect(await main([...args, '--preview', '--json', '--lang', 'en'], tty), error).toBe(0); expect(JSON.parse(output)).toMatchObject({ status: expect.any(String), registry: expect.any(Object) }); // --json on a TTY: the full record, unchanged
  const different = args.map(value => value === '3' ? '4' : value);
  output = ''; error = ''; expect(await main([...different, '--apply', '--lang', 'tr'], terminal)).toBe(78); expect(error).toContain('deckent coding template');
});

it.runIf(process.platform === 'linux')('the verification card saves only what a person approved to the end, in setup and on its own command', async () => {
  const fresh = await setup(), env = { ...fresh.options.env, TERM: 'xterm-256color' }, audits = fresh.auditCount();
  const wizard = await inPty(resolve('tests/fixtures/setup-verification-driver.mjs'), fresh.root, { ...env, ...personMarkersUnset() },
    JSON.stringify({ locale: 'tr' }), [['Enter onayla', 'y'], ['PageUp/PageDown', '\r', 'fresh'], ['PageUp/PageDown', 'n']], 'tty', true);
  expect(wizard.status, wizard.output).toBe(0);
  expect(wizard.output).toContain('Teslim edilen commit'); expect(wizard.output).toContain('deckent coding template --approve-verification');
  const before = await readFile(fresh.path, 'utf8'), saved = JSON.parse(before);
  expect(saved.admission.registry.kinds[0]).not.toHaveProperty('verificationInput');
  expect(saved.execution.adoption?.verification).toBeUndefined(); expect(fresh.auditCount()).toBe(audits + 1);
  const approve = ['coding', 'template', '--approve-verification'];
  const refused = await cliInPty(fresh.root, env, ['run', 'create', '--scope', 's', '--verify-delivery', 'delivery', '--json'], []);
  expect(refused.output).toContain('ADOPTION_VERIFICATION_NOT_CONFIGURED');
  const marked = await cliInPty(fresh.root, { ...env, AI_AGENT: '1' }, approve, []);
  expect(marked.status).not.toBe(0); expect(marked.output).toContain('AUTHORITY_WITNESS_REQUIRED');
  const no = await cliInPty(fresh.root, env, [...approve, '--lang', 'tr'], [
    // The early y turns one page after its one-second hold; a key before that would drop it.
    ['y onayla', 'y'], ['PageUp/PageDown', '\u001b[6~', 'fresh'], ['PageUp/PageDown', '\u001b[6~'], ['PageUp/PageDown', '\u001b[6~', 'fresh'], ['verificationInput', 'n'],
  ], [24, 80]);
  expect(no.output).toContain('PageUp/PageDown');
  expect(no.output).toContain('verificationInput'); expect(no.status).toBe(1);
  expect(await readFile(fresh.path, 'utf8')).toBe(before);
  const yes = await cliInPty(fresh.root, env, [...approve, '--lang', 'en'], [['y confirm', 'y'], ['press Yes again', 'y', 'fresh']]);
  expect(yes.status, yes.output).toBe(0); expect(yes.output).toContain('Verify the delivered commit');
  expect(fresh.auditCount()).toBe(audits + 3);
});

it.runIf(process.platform === 'linux')('an expired verification card saves nothing and names the next command', async () => {
  const timed = await setup();
  await timed.mutate(config => { config['approvals'] = { sessionTtlMs: 2000 }; });
  const expired = await inPty(resolve('tests/fixtures/setup-verification-driver.mjs'), timed.root,
    { ...timed.options.env, TERM: 'xterm-256color', ...personMarkersUnset() }, JSON.stringify({ locale: 'en' }), [['Enter confirm', 'y']], 'tty', true);
  expect(expired.output).toContain('Approval timed out. The verification input was not saved.');
  expect(expired.output).toContain('deckent coding template --approve-verification');
  expect(await readFile(timed.path, 'utf8')).not.toContain('verificationInput');
});

it.runIf(process.platform === 'linux')('headless init saves an explicitly approved verification input once and refuses an AI caller', async () => {
  const native = await setup();
  await native.mutate(config => { delete config.execution!.docker; });
  const workers = await nativeClaudeWorkers(native.root, 's', native.options, '2.1.321');
  for (const locale of ['en', 'tr']) {
    let output = '';
    const context = { root: native.root, env: native.options.env, stdout: { write(text: string) { output += text; } }, stderr: { write() {} } };
    expect(await main(['coding', '--lang', locale], context)).toBe(0);
    expect(output).toContain(`--scope s --connection ${workers.profiles[0]!.id}`);
  }
  const flags = ['init', '--yes', '--scope', 's', '--lang', 'en', '--approve-verification-input', '--provider', 'claude', '--connection', workers.profiles[0]!.id];
  const run = (extra = {}) => cliInPty(native.root, { ...native.options.env, TERM: 'xterm-256color', ...extra }, flags, []);
  const original = await readFile(native.path, 'utf8');
  expect((await run({ AI_AGENT: '1' })).output).toContain('AUTHORITY_WITNESS_REQUIRED');
  expect(await readFile(native.path, 'utf8')).toBe(original);
  const result = await run(); expect(result.status, result.output).toBe(0);
  expect(result.output).toContain('verificationInput'); expect(result.output).toContain('Verification input saved');
  const bytes = await readFile(native.path, 'utf8');
  expect(JSON.parse(bytes).admission.registry.kinds[0].verificationInput).toMatchObject({ noChangeAllowed: true, workClass: 'feature' });
  expect((await run()).output).toContain('deckent coding template --approve-verification');
  expect(await readFile(native.path, 'utf8')).toBe(bytes);
});

});

it.skipIf(process.platform === 'win32')('U4-1r: selected image B reaches discovery and both previews/applies despite configured fallback A', async () => {
  const f = await setup(), image = `sha256:${'b'.repeat(64)}`, seen: string[] = [];
  const dependencies = { ...person, detect: async (_provider: string, settings: typeof docker) => { seen.push(settings.imageId); return 'codex-cli 0.159.2'; } };
  const before = await readFile(f.path, 'utf8');
  const preview = await initializeNativeCodingRegistry(f.root, { ...request, image }, f.options, dependencies);
  expect(JSON.stringify(preview.profile)).toContain(image); expect(await readFile(f.path, 'utf8')).toBe(before);
  await expect(initializeNativeCodingRegistry(f.root, { ...request, image, expect: 'c'.repeat(64), apply: true }, f.options, dependencies)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  const applied = await initializeNativeCodingRegistry(f.root, { ...request, image, expect: preview.expect!, apply: true }, f.options, dependencies);
  expect(applied.registry).toEqual(preview.registry); expect(seen).toEqual([image, image]);
  expect((await initializeNativeCodingRegistry(f.root, { ...request, image }, f.options, dependencies)).status).toBe('current');
  await expect(initializeNativeCodingRegistry(f.root, { ...request, image: docker.imageId }, f.options, dependencies)).rejects.toMatchObject({ code: 'INITIAL_REGISTRY_EXISTS' });
});

async function reviewWorker() {
  const f = await setup();
  await f.mutate(config => { delete config.execution!.docker; });
  const { profiles } = await nativeClaudeWorkers(f.root, 's', f.options, '2.1.321');
  await initializeNativeCodingRegistry(f.root, { ...request, provider: 'claude', discovery: 'disabled', connection: profiles[0]!.id, apply: true }, f.options, person);
  const preview = async (...extra: string[]) => {
    let output = '', error = '';
    const code = await main(['coding', 'template', '--provider', 'claude', '--kind', 'independent-review', '--work-class', 'review', '--preview', ...extra],
      { root: f.root, env: f.options.env, configureCodingTemplate: configureNativeCodingTemplate,
        stdout: { write(text: string) { output += text; } }, stderr: { write(text: string) { error += text; } } });
    return { code, output, error };
  };
  return { ...f, profiles, preview };
}

it.runIf(process.platform === 'linux')('R3: review previews the sole bound worker among connected models, without writing or overriding Docker', async () => {
  const f = await reviewWorker(), before = await readFile(f.path, 'utf8');
  const result = await f.preview('--json');
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({ status: 'preview', connection: f.profiles[0]!.id, kind: { workspaceDelivery: 'none' } });
  expect((await f.preview('--docker')).error).toContain('CODING_TEMPLATE_IMAGE_REQUIRED');
  const args = ['coding', 'template', '--provider', 'claude', '--kind', 'independent-review', '--work-class', 'review'];
  const env = { ...f.options.env, TERM: 'xterm-256color', DECKENT_LANGUAGE: 'en' };
  const cancelled = await cliInPty(f.root, env, args, [['Cancel, write nothing', 'n']]);
  expect(cancelled.output).toContain('Work class: none → review');
  expect(cancelled.status).toBe(1);
  expect(await readFile(f.path, 'utf8')).toBe(before);
  const applied = await cliInPty(f.root, env, args, [['Cancel, write nothing', 'y']]);
  expect(applied.status, applied.output).toBe(0);
  expect((await f.preview('--json')).output).toContain('unchanged');
});

it.runIf(process.platform === 'linux')('R3: multiple bound workers require an explicit choice with a complete command for each', async () => {
  const f = await reviewWorker(), second = f.profiles[1]!.id;
  await configureNativeCodingTemplate(f.root, { provider: 'claude', kind: 'second', connection: second, apply: true }, f.options, person);
  const before = await readFile(f.path, 'utf8');
  for (const lang of ['en', 'tr']) {
    const result = await f.preview('--lang', lang);
    expect(result.code).not.toBe(0);
    for (const row of f.profiles.slice(0, 2)) expect(result.error).toContain('deckent coding template --provider claude --kind independent-review --work-class review --connection ' + row.id);
  }
  expect((await f.preview('--connection', second)).code).toBe(0);
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

it('only an explicit witnessed review template adds the built-in review evaluator and non-delivering kind', async () => {
  const f = await setup();
  const initial = await initializeNativeCodingRegistry(f.root, { ...request, apply: true }, f.options, { ...detected, ...person });
  const review = { provider: request.provider, kind: 'independent-review', workClass: 'review' };
  expect(initial.registry.kinds.map(row => row.kind)).toEqual([request.kind]);
  const preview = await configureNativeCodingTemplate(f.root, { ...review, apply: false }, f.options, person);
  expect(preview.kind).toMatchObject({ kind: review.kind, workspaceDelivery: 'none' });
  expect(preview.registry.evaluators).toContainEqual({ id: review.kind, version: 1, implementation: { id: review.kind, version: 1 } });
  await expect(configureNativeCodingTemplate(f.root, { ...review, apply: true }, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
  const done = await configureNativeCodingTemplate(f.root, { ...review, apply: true, digest: preview.digest }, f.options, person);
  expect(done.registry).toEqual(preview.registry);
  expect((await configureNativeCodingTemplate(f.root, { ...review, apply: false }, f.options, person)).status).toBe('unchanged');
  const status = async () => {
    let text = '';
    const inspect = async (): Promise<FirstPackageState> => ({ schemaVersion: 1, scopeId: 's', state: 'installed', package: null, conflicts: [], previewDigest: null,
      members: [{ kind: 'agent', id: 'reviewer', version: 1, availability: 'ready', workClasses: ['review'], purposeKey: 'agents.package.purpose.reviewer' }] });
    await agentsCommand(['agents', 'setup', '--status', '--scope', 's', '--lang', 'en'], { root: f.root, env: f.options.env,
      agentPackage: { inspect, trust: inspect, install: inspect }, stdout: { write(chunk: string) { text += chunk; } } });
    return text;
  };
  expect(await status()).not.toContain('The reviewer gets no work');
  const off = { ...review, workClass: 'off', apply: true };
  for (const locale of ['en', 'tr']) {
    let output = '', error = '';
    const cli = { root: f.root, env: f.options.env, configureCodingTemplate: configureNativeCodingTemplate,
      stdout: { write(text: string) { output += text; } }, stderr: { write(text: string) { error += text; } } };
    const flags = ['coding', 'template', '--provider', off.provider, '--kind', off.kind, '--work-class', 'off', '--lang', locale];
    expect(await main([...flags, '--preview'], cli), error).toBe(0);
    expect(output).toContain(locale === 'en' ? 'Jobs already started keep their reviews' : 'Başlamış işlerin incelemeleri korunacak');
    expect(output).toContain(locale === 'en' ? 'Propose plans awaiting approval again' : 'Onay bekleyen planları yeniden önerin');
    await refusedOffTerminal(f.path, () => main([...flags, '--apply'], cli), () => error);
  }
  const stop = await configureNativeCodingTemplate(f.root, { ...off, apply: false }, f.options, person);
  expect(stop.classReview?.changes).toContainEqual(expect.objectContaining({ kind: review.kind, previousClassId: 'review', classId: null }));
  await expect(configureNativeCodingTemplate(f.root, off, f.options, person)).rejects.toMatchObject({ code: 'CODING_TEMPLATE_WORK_CLASS_REVIEW' });
  await expect(configureNativeCodingTemplate(f.root, { ...off, digest: preview.digest }, f.options, person)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  const disabled = await configureNativeCodingTemplate(f.root, { ...off, digest: stop.digest }, f.options, person);
  expect(disabled.registry.workClasses?.bindings).not.toContainEqual({ kind: review.kind, classId: 'review' });
  expect(disabled.registry.kinds).toEqual(done.registry.kinds);
  expect(await status()).toContain('The reviewer gets no work');
  expect((await configureNativeCodingTemplate(f.root, { ...off, apply: false }, f.options, person)).status).toBe('unchanged');
  const again = await configureNativeCodingTemplate(f.root, { ...review, apply: false }, f.options, person);
  expect(again.registry.workClasses?.bindings).toEqual(done.registry.workClasses?.bindings);
});
