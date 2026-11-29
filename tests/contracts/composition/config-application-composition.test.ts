import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '../../../src/composition/core/config/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { getConfigFieldDefault, loadConfig, productResourcePath, resolveProductLayout, prepareProductFile } from '#platform/index.js';
beforeEach(context => {
  if (process.platform === 'win32') context.skip('LOCAL_OS_PRINCIPAL_UNSUPPORTED: configured policy/integrity flows require a verified POSIX UID; Windows userInfo.uid is -1');
});
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'config-app-')); roots.push(root);
  const options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global') } };
  await applyPolicyTemplateInstallation(root, 'installation');
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot: root }), 'ledger', ['-wal', '-shm', '-journal']);
  openSqliteLedger(ledger, getConfigFieldDefault('storage').sqlite).close();
  const principal = await resolveConfiguredConfigPrincipal(root, 'installation', options);
  const app = createConfiguredConfigApplication(root, options), path = join(root, '.deckent/config.json');
  const command = { principal, scopeId: 'installation', commandId: 'c1' };
  return { root, path, options, principal, app, command };
}
describe('configured config through real policy, ledger audit and atomic writer', () => {
  it('sets, snapshots a versioned backup, records value-free sealed audit and unsets', async () => {
    const f = await setup(); const installed = await readFile(f.path, 'utf8'); // INSTALL-FLOW: the fresh policy install also writes the first-session config
    const first = await f.app.set({ ...f.command, keyPath: 'max_workers', value: 2 });
    expect(first.backupPath).not.toBeNull(); expect(await readFile(first.backupPath!, 'utf8')).toBe(installed); expect((await loadConfig(f.root, f.options)).max_workers).toBe(2);
    const bytes = await readFile(f.path, 'utf8'); const inspected = await f.app.inspect();
    const result = await f.app.set({ ...f.command, commandId: 'c2', keyPath: 'max_workers', value: 3, expect: inspected.digest });
    expect(result.backupPath).not.toBeNull(); expect(await readFile(result.backupPath!, 'utf8')).toBe(bytes);
    expect(JSON.parse(await readFile(f.path, 'utf8'))).toMatchObject({ max_workers: 3 });
    const db = new DatabaseSync(productResourcePath(resolveProductLayout({ projectRoot: f.root }), 'ledger'), { readOnly: true });
    try { const rows = db.prepare('SELECT record FROM audit_events').all(); expect(rows).toHaveLength(3); expect(JSON.parse(String(rows[0]!['record'])).event.subject).toMatchObject({ kind: 'authority-change', action: 'apply', installer: { basis: 'system-policy-rows', packageId: 'beuser-system-policy', dataRevision: 1 } }); const recorded = JSON.stringify(rows); expect(recorded).toContain('config-change'); expect(recorded).not.toContain('"value"'); } finally { db.close(); }
    await f.app.unset({ ...f.command, commandId: 'c3', keyPath: 'max_workers' }); expect((await loadConfig(f.root, f.options)).max_workers).toBe('auto');
  });
  it('refuses invalid value, stale preimage, secrets and denied authority without file changes', async () => {
    const f = await setup(); await f.app.set({ ...f.command, keyPath: 'max_workers', value: 2 });
    const inspected = await f.app.inspect(), bytes = await readFile(f.path, 'utf8');
    const backups = async () => (await readdir(join(f.root, '.deckent'))).filter(name => name.includes('.bak.'));
    const before = await backups(); // INSTALL-FLOW: the first set backs up the installer-written config; refusals add none
    await expect(f.app.set({ ...f.command, keyPath: 'max_workers', value: -1 })).rejects.toThrow(); expect(await readFile(f.path, 'utf8')).toBe(bytes);
    await writeFile(f.path, `${JSON.stringify({ schema_version: 4, max_workers: 3 })}\n`); const changed = await readFile(f.path, 'utf8');
    await expect(f.app.set({ ...f.command, keyPath: 'max_workers', value: 4, expect: inspected.digest })).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    await expect(f.app.set({ ...f.command, keyPath: 'secrets.backend', value: 'should-never-print' })).rejects.toMatchObject({ code: 'CONFIG_SECRET_SECTION_REFUSED' });
    await expect(f.app.set({ ...f.command, principal: { ...f.principal, subject: 'other' }, keyPath: 'max_workers', value: 4 })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await readFile(f.path, 'utf8')).toBe(changed); expect(await backups()).toEqual(before); expect(before).toHaveLength(1);
  });
  it('SEC-3 (F33): refuses a project-layer $DECK: reference at write time, before the file or its backups change', async () => {
    const f = await setup(); await f.app.set({ ...f.command, keyPath: 'max_workers', value: 2 });
    const bytes = await readFile(f.path, 'utf8'), backups = async () => (await readdir(join(f.root, '.deckent'))).filter(name => name.includes('.bak.'));
    const before = await backups();
    const refusal = await f.app.set({ ...f.command, commandId: 'sec3', keyPath: 'projectName', value: '$DECK:PROJECT_SECRET' }).then(() => null, (error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'projectName', reason: 'SECRET_REFERENCE_PROJECT_LAYER' }] });
    expect(JSON.stringify(refusal) + String((refusal as Error).message)).not.toContain('PROJECT_SECRET');
    expect(await readFile(f.path, 'utf8')).toBe(bytes); expect(await backups()).toEqual(before);
    // SF: with one file for both layers a project-addressed write is still refused there (the value it sets is checked as a project value).
    const shared = createConfiguredConfigApplication(f.root, { env: { DECKENT_GLOBAL_HOME: join(f.root, '.deckent') } });
    await expect(shared.set({ ...f.command, commandId: 'sec3-shared', keyPath: 'projectName', value: '$DECK:PROJECT_SECRET' }))
      .rejects.toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'projectName', reason: 'SECRET_REFERENCE_PROJECT_LAYER' }] });
    expect(await readFile(f.path, 'utf8')).toBe(bytes);
    // SF: replacing the installation's existing reference with a plain value through the project address is refused like setting one.
    await shared.set({ ...f.command, commandId: 'sec3-installation', keyPath: 'projectName', value: '$DECK:PROJECT_SECRET', layer: 'global' });
    await expect(shared.set({ ...f.command, commandId: 'sec3-replace', keyPath: 'projectName', value: 'plain-name' }))
      .rejects.toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'projectName', reason: 'SECRET_REFERENCE_PROJECT_LAYER' }] });
  });
  it('identifies env overrides and leaves project value explicitly overridden', async () => {
    const f = await setup(); const app = createConfiguredConfigApplication(f.root, { env: { ...f.options.env, DECKENT_LANGUAGE: 'tr' } });
    expect(await app.explain({ keyPath: 'language' })).toMatchObject({ source: 'env', value: 'tr' });
    const result = await app.set({ ...f.command, keyPath: 'language', value: 'en' }); expect(result.overridden).toBe(true);
    expect(JSON.parse(await readFile(f.path, 'utf8')).language).toBe('en');
    // SF: one file for both layers (the global home is the project's .deckent) is read once, as the installation layer: a global write of a key
    // the file already holds is not overridden by its own copy, an installation-only value in it does not refuse an unrelated project write, and
    // a project-addressed write of that installation-only key is still refused.
    const shared = createConfiguredConfigApplication(f.root, { env: { DECKENT_GLOBAL_HOME: join(f.root, '.deckent') } });
    const model = (modelId: string) => ({ providerId: 'p', providerVersion: 1, modelId, modelVersion: 1 });
    await shared.set({ ...f.command, commandId: 'sf-name', keyPath: 'projectName', value: 'first' });
    expect((await shared.set({ ...f.command, commandId: 'sf-name-global', keyPath: 'projectName', value: 'second', layer: 'global' })).overridden).toBe(false);
    await shared.set({ ...f.command, commandId: 'sf-default', keyPath: 'terminal.defaultModel', value: model('mine'), layer: 'global' });
    await shared.set({ ...f.command, commandId: 'sf-unrelated', keyPath: 'max_workers', value: 2 });
    await shared.set({ ...f.command, commandId: 'sf-same-section', keyPath: 'terminal.theme', value: 'dark' });
    expect(JSON.parse(await readFile(f.path, 'utf8'))).toMatchObject({ language: 'en', projectName: 'second', max_workers: 2, terminal: { defaultModel: model('mine'), theme: 'dark' } });
    await expect(shared.set({ ...f.command, commandId: 'sf-default-project', keyPath: 'terminal.defaultModel', value: model('team') }))
      .rejects.toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'terminal.defaultModel', reason: 'TERMINAL_DEFAULT_MODEL_PROJECT_LAYER' }] });
    // SF: removing it through the project address is refused like setting it; the installation's package-store limit is not changed through the
    // project address (the merge ignores a project value of it).
    await expect(shared.unset({ ...f.command, commandId: 'sf-default-unset', keyPath: 'terminal.defaultModel' }))
      .rejects.toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'terminal.defaultModel', reason: 'TERMINAL_DEFAULT_MODEL_PROJECT_LAYER' }] });
    // SF: removing an installation policy bound that has no default through the project address is refused with that section's code.
    const decision = { schemaVersion: 1, limits: { maxCaseBytes: 4096, maxEvidence: 4, maxOptions: 4, maxChecks: 4, maxTextBytes: 1024 }, thresholds: { choice: 0.9, sufficiency: 0.8 } };
    await shared.set({ ...f.command, commandId: 'sf-decision', keyPath: 'decision', value: decision, layer: 'global' });
    await expect(shared.unset({ ...f.command, commandId: 'sf-decision-unset', keyPath: 'decision' }))
      .rejects.toMatchObject({ code: 'CONFIG_VALIDATION', issues: [{ path: 'decision', reason: 'DECISION_POLICY_INVALID' }] });
    await shared.set({ ...f.command, commandId: 'sf-store-global', keyPath: 'installation.sealedPackageStoreMaxBytes', value: 1073741824, layer: 'global' });
    await shared.set({ ...f.command, commandId: 'sf-store-project', keyPath: 'installation.sealedPackageStoreMaxBytes', value: 5368709120 });
    expect(JSON.parse(await readFile(f.path, 'utf8')).installation.sealedPackageStoreMaxBytes).toBe(1073741824);
  });
});

it('sets a sparse project override over globally declared execution without copying siblings, and rejects bad leaves before audit', async () => {
  const f = await setup();
  const execution = { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
    logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 },
    git: { gitExecutable: 'git', timeoutMs: 5000 } };
  await f.app.set({ ...f.command, keyPath: 'execution', value: execution, layer: 'global' });
  await f.app.set({ ...f.command, commandId: 'sparse', keyPath: 'execution.docker.memoryBytes', value: 1073741824 });
  expect(JSON.parse(await readFile(f.path, 'utf8'))).toMatchObject({ execution: { docker: { memoryBytes: 1073741824 } } });
  expect(JSON.parse(await readFile(f.path, 'utf8')).execution.docker.executable).toBeUndefined();
  expect((await loadConfig(f.root, f.options)).execution?.docker.executable).toBe('docker');
  expect(await f.app.explain({ keyPath: 'execution.docker.memoryBytes' })).toMatchObject({ source: 'project', value: 1073741824 });
  const before = await readFile(f.path, 'utf8'); const db = new DatabaseSync(productResourcePath(resolveProductLayout({ projectRoot: f.root }), 'ledger'), { readOnly: true });
  try { const count = db.prepare('SELECT count(*) as count FROM audit_events').get();
    await expect(f.app.set({ ...f.command, keyPath: 'execution.docker.memoryBytes', value: -1 })).rejects.toThrow();
    expect(await readFile(f.path, 'utf8')).toBe(before); expect(db.prepare('SELECT count(*) as count FROM audit_events').get()).toEqual(count);
  } finally { db.close(); }
});

it('validates sparse discriminated-union overlays against the selected original branch', async () => {
  const f = await setup();
  const execution = { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
    logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 },
    git: { gitExecutable: 'git', timeoutMs: 5000 }, workTargets: { schemaVersion: 1, targets: [{ id: 'main', kind: 'git', path: '/tmp/target', baseRef: 'refs/heads/main' }] } };
  await f.app.set({ ...f.command, keyPath: 'execution', value: execution, layer: 'global' });
  await f.app.set({ ...f.command, commandId: 'union-overlay', keyPath: 'execution.workTargets.schemaVersion', value: 2 });
  expect((await loadConfig(f.root, f.options)).execution?.workTargets).toMatchObject({ schemaVersion: 2, targets: execution.workTargets.targets });
  expect(JSON.parse(await readFile(f.path, 'utf8')).execution.workTargets).toEqual({ schemaVersion: 2 });
  const before = await readFile(f.path, 'utf8');
  for (const [keyPath, value] of [['execution.workTargets.schemaVersion', 999], ['execution.workTargets', null], ['storage.sqlite', null]] as const) {
    await expect(f.app.set({ ...f.command, keyPath, value })).rejects.toThrow(); expect(await readFile(f.path, 'utf8')).toBe(before);
  }
});


it('CLI absent fence creates a missing global document and refuses a second publication without audit or backup changes', async () => {
  const { configCommand } = await import('#surfaces/core/config/index.js');
  const f = await setup(), output: string[] = [];
  const ctx = { root: f.root, env: f.options.env, configApplication: createConfiguredConfigApplication,
    resolveConfigPrincipal: resolveConfiguredConfigPrincipal, stdout: { write: (value: string) => { output.push(value); } } };
  const args = ['config', 'set', 'max_workers', '2', '--global', '--expect', 'absent', '--scope', 'installation', '--command-id', 'absent-create'];
  await configCommand(args, ctx);
  const globalPath = join(f.root, 'global/config.json'), bytes = await readFile(globalPath, 'utf8');
  expect(JSON.parse(bytes).max_workers).toBe(2);
  const db = new DatabaseSync(productResourcePath(resolveProductLayout({ projectRoot: f.root }), 'ledger'), { readOnly: true });
  try {
    const before = db.prepare('SELECT count(*) as count FROM audit_events').get();
    await expect(configCommand(args, ctx)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect(db.prepare('SELECT count(*) as count FROM audit_events').get()).toEqual(before);
  } finally { db.close(); }
  expect(await readFile(globalPath, 'utf8')).toBe(bytes);
  expect((await readdir(join(f.root, 'global'))).filter(name => name.includes('.bak.'))).toHaveLength(0);
});
