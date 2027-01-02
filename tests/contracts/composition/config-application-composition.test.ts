import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir, rename, symlink } from 'node:fs/promises';
import { existsSync, symlinkSync, unlinkSync } from 'node:fs';
import { TARGET_SWAPS, targetSwap } from '../support/target-swap.js';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '../../../src/composition/core/config/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { agentShellHardFloor } from '#adapters/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { type ConfigLoadOptions, clearConfigCache, getConfigFieldDefault, loadConfig, productResourcePath, resolveProductLayout, prepareProductFile } from '#platform/index.js';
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
  });
  it('identifies env overrides and leaves project value explicitly overridden', async () => {
    const f = await setup(); const app = createConfiguredConfigApplication(f.root, { env: { ...f.options.env, DECKENT_LANGUAGE: 'tr' } });
    expect(await app.explain({ keyPath: 'language' })).toMatchObject({ source: 'env', value: 'tr' });
    const result = await app.set({ ...f.command, keyPath: 'language', value: 'en' }); expect(result.overridden).toBe(true);
    expect(JSON.parse(await readFile(f.path, 'utf8')).language).toBe('en');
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

it('rejects the project itself as work target before writing, including a whole execution section', async () => {
  const f = await setup(), git = { gitExecutable: 'git', timeoutMs: 5000 };
  await f.app.set({ ...f.command, keyPath: 'execution', value: { git } });
  const before = await readFile(f.path, 'utf8');
  const workTargets = { schemaVersion: 1, targets: [{ id: 'target', kind: 'git', path: f.root, baseRef: 'refs/heads/work' }] };
  for (const [keyPath, value] of [['execution.workTargets', workTargets], ['execution', { git, workTargets }]] as const) {
    await expect(createConfiguredConfigApplication(f.root, f.options, undefined, { attest: async () => true }).submit('set', { ...f.command, commandId: 'bad-target', keyPath, value })).rejects.toMatchObject({ code: 'WORK_TARGET_IS_PROJECT' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
  }
});

it('removes a project-root work target that both layers hold, one layer at a time', async () => {
  const f = await setup(), globalPath = join(f.root, 'global/config.json');
  const execution = { git: { gitExecutable: 'git', timeoutMs: 5000 }, workTargets: { schemaVersion: 1, targets: [{ id: 'target', kind: 'git', path: f.root, baseRef: 'refs/heads/work' }] } };
  await f.app.set({ ...f.command, keyPath: 'max_workers', value: 2, layer: 'global' });
  for (const path of [f.path, globalPath]) await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), execution }));
  clearConfigCache();
  const app = createConfiguredConfigApplication(f.root, f.options, undefined, { attest: async () => true });
  for (const layer of ['project', 'global'] as const) await app.submit('unset', { ...f.command, commandId: 'unset-' + layer, keyPath: 'execution.workTargets', layer });
  clearConfigCache();
  expect((await loadConfig(f.root, f.options)).execution?.workTargets).toBeUndefined();
});

async function globalCommand() {
  const { configCommand } = await import('#surfaces/core/config/index.js');
  const { loadConfiguredInstallationIdentity } = await import('#composition/core/scoped-request/index.js');
  const f = await setup(), global = join(f.root, 'global/config.json');
  await f.app.set({ ...f.command, keyPath: 'max_workers', value: 2, layer: 'global' });
  const cli = (...args: string[]) => configCommand(['config', ...args, '--global'], {
    root: f.root, env: { ...f.options.env, TERM: 'xterm-256color' }, stdin: { isTTY: true }, stdout: { isTTY: true, write() {} },
    loadInstallationIdentity: loadConfiguredInstallationIdentity, resolveConfigPrincipal: resolveConfiguredConfigPrincipal,
    configApplication: (root, options) => createConfiguredConfigApplication(root, options, undefined, { attest: async () => true }),
  });
  return { ...f, global, cli };
}

it.each(['execution.workTargets', 'execution'])('CLI repairs a sparse global project-root target with unset %s without allowing it back', async key => {
  const f = await globalCommand(), workTargets = { schemaVersion: 1, targets: [{ id: 'target', kind: 'git', path: f.root, baseRef: 'refs/heads/work' }] };
  await f.app.set({ ...f.command, keyPath: 'execution', value: { git: { gitExecutable: 'git' } } });
  const project = await readFile(f.path, 'utf8');
  await writeFile(f.global, JSON.stringify({ max_workers: 2, execution: { workTargets } }));
  await f.cli('unset', key);
  expect(JSON.parse(await readFile(f.global, 'utf8'))).toMatchObject({ max_workers: 2 });
  expect((await loadConfig(f.root, { ...f.options, globalOnly: true })).execution).toBeNull();
  await expect(f.cli('set', 'execution.workTargets', JSON.stringify(workTargets))).rejects.toMatchObject({ code: 'WORK_TARGET_IS_PROJECT' });
  expect(await readFile(f.path, 'utf8')).toBe(project);
});

it('CLI edits a sparse global admission overlay and retains its other limits', async () => {
  const f = await globalCommand();
  await f.app.set({ ...f.command, keyPath: 'admission', value: { registry: {}, poolId: 'p', ordering: 'input-order', executionSlots: 2, inFlightSlots: 2 } });
  await f.cli('set', 'admission.graph.maxTasks', '12');
  await f.cli('set', 'admission.graph.maxEdges', '32');
  await f.cli('unset', 'admission.graph.maxTasks');
  expect(JSON.parse(await readFile(f.global, 'utf8')).admission).toEqual({ graph: { maxEdges: 32 } });
  await f.cli('unset', 'admission.graph.maxEdges');
  expect((await loadConfig(f.root, { ...f.options, globalOnly: true })).admission).toBeNull();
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


it('uses the command language when the next global write recovers an abandoned lock', async () => {
  const { configCommand } = await import('#surfaces/core/config/index.js');
  const f = await setup(), warnings: string[] = [];
  await mkdir(f.options.env.DECKENT_GLOBAL_HOME);
  const path = join(f.options.env.DECKENT_GLOBAL_HOME, 'config.json');
  await writeFile(`${path}.write-lock`, '{"createdAt":"2000-01-01T00:00:00Z"}');
  await configCommand(['config', 'set', 'language', '"en"', '--global', '--scope', 'installation', '--lang', 'tr'], {
    root: f.root, env: { ...f.options.env, DECKENT_LANGUAGE: 'en' }, configApplication: createConfiguredConfigApplication,
    resolveConfigPrincipal: resolveConfiguredConfigPrincipal, stdout: { write() {} }, stderr: { write: value => { warnings.push(value); } },
  });
  expect(warnings.join('')).toContain(`kilidi geri alındı: ${path}.write-lock`);
  expect(JSON.parse(await readFile(path, 'utf8')).language).toBe('en');
});

it('CLI absent fence creates a missing global document and refuses a second publication without audit or backup changes', async () => {
  const { configCommand } = await import('#surfaces/core/config/index.js');
  const f = await setup(), output: string[] = [];
  const { loadConfiguredInstallationIdentity } = await import('#composition/core/scoped-request/index.js');
  const ctx = { root: f.root, env: f.options.env, loadInstallationIdentity: loadConfiguredInstallationIdentity, configApplication: createConfiguredConfigApplication,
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
  const global = f.options.env.DECKENT_GLOBAL_HOME, actual = join(f.root, 'gs');
  await rename(global, actual);
  await symlink(actual, global);
  await configCommand(['config', 'set', 'language', '"tr"', '--global', '--scope', 'installation'], ctx);
  expect(JSON.parse(await readFile(join(actual, 'config.json'), 'utf8')).language).toBe('tr');
  const backups = (await readdir(actual)).filter(name => name.startsWith('config.json.bak.'));
  expect(backups).toHaveLength(1);
  expect(await readFile(join(actual, backups[0]!), 'utf8')).toBe(bytes);
  output.length = 0;
  await configCommand(['config', 'explain', 'language', '--global', '--json'], ctx);
  expect(JSON.parse(output.join(''))).toMatchObject({ value: 'tr', source: 'global' });
  // The folder alias never relaxes custody of the metadata beneath it.
  await symlink(f.root, join(actual, 'installation-identity'));
  await expect(configCommand(['config', 'set', 'language', '"en"', '--global', '--scope', 'installation'], ctx))
    .rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_UNAVAILABLE' });
  expect(JSON.parse(await readFile(join(actual, 'config.json'), 'utf8')).language).toBe('tr');
});

it.each(TARGET_SWAPS)('refuses a global config parent switched under the lock even with identical bytes (%s)', async kind => {
  const { configCommand } = await import('#surfaces/core/config/index.js');
  const f = await setup(), alias = join(f.root, 'alias'), first = join(f.root, 'one'), second = join(f.root, 'two');
  for (const parent of [first, second]) {
    await mkdir(join(parent, 'global'), { recursive: true });
    await writeFile(join(parent, 'global/config.json'), '{}');
  }
  const folders = targetSwap(kind, alias, first, second); let moved = folders.now;
  let locked = false;
  const ctx = { root: f.root, env: { DECKENT_GLOBAL_HOME: join(alias, 'global') }, stdout: { write: () => true },
    resolveConfigPrincipal: resolveConfiguredConfigPrincipal,
    configApplication: (root: string, options: ConfigLoadOptions) =>
      createConfiguredConfigApplication(root, options, () => {
        locked = existsSync(join(moved.a, 'global/config.json.write-lock'));
        moved = folders.swap();
      }) };
  await expect(configCommand(['config', 'set', 'language', '"tr"', '--global', '--scope', 'installation'], ctx))
    .rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(locked).toBe(true);
  for (const parent of [moved.a, moved.b]) {
    expect(await readFile(join(parent, 'global/config.json'), 'utf8')).toBe('{}');
    expect(await readdir(join(parent, 'global'))).toEqual(['config.json']);
  }
});

it.each(TARGET_SWAPS)('pins the global parent before terminal principal resolution with separate project data (%s)', async kind => {
  const { terminalConfigWrite } = await import('#surfaces/core/config/index.js');
  const f = await setup(), alias = join(f.root, 'alias'), first = join(f.root, 'one'), second = join(f.root, 'two');
  for (const parent of [first, second]) {
    await mkdir(join(parent, 'global'), { recursive: true });
    await writeFile(join(parent, 'global/config.json'), '{}');
  }
  const folders = targetSwap(kind, alias, first, second); let moved = folders.now;
  const env = { DECKENT_GLOBAL_HOME: join(alias, 'global') };
  const ctx = { root: f.root, env, configApplication: createConfiguredConfigApplication,
    async resolveConfigPrincipal(root: string, scope: string, options: ConfigLoadOptions) {
      const principal = await resolveConfiguredConfigPrincipal(root, scope, options);
      moved = folders.swap();
      return principal;
    } };
  await expect(terminalConfigWrite(f.root, { action: 'set', keyPath: 'language', value: 'tr', layer: 'global' }, ctx, { env }, 'en'))
    .rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  for (const parent of [moved.a, moved.b]) {
    expect(await readFile(join(parent, 'global/config.json'), 'utf8')).toBe('{}');
    expect(await readdir(join(parent, 'global'))).toEqual(['config.json']);
  }
});

it('one-file layout under a second folder name: one governed global write, no project write, no AI edit through a name; a repointed name stops the write', async () => {
  const f = await setup(), local = dirname(f.path), alias = join(f.root, 'installation'), other = join(f.root, 'other');
  await symlink(local, alias); await mkdir(other); await writeFile(join(other, 'config.json'), '{}');
  const options = { env: { HOME: join(f.root, 'home'), DECKENT_GLOBAL_HOME: alias } }, layout = resolveProductLayout({ projectRoot: f.root });
  const app = (guard?: () => void) => createConfiguredConfigApplication(f.root, options, guard);
  const change = { ...f.command, keyPath: 'max_workers', value: 3 };
  await expect(app().set({ ...change, layer: 'project' })).rejects.toMatchObject({ code: 'CONFIG_LAYER_INVALID' });
  const before = await readFile(f.path, 'utf8'), files = await readdir(local);
  await expect(app(() => { unlinkSync(alias); symlinkSync(other, alias); }).set({ ...change, layer: 'global' })).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect([await readFile(f.path, 'utf8'), await readFile(join(other, 'config.json'), 'utf8')]).toEqual([before, '{}']);
  expect([await readdir(local), await readdir(other)]).toEqual([files, ['config.json']]);
  unlinkSync(alias); symlinkSync(local, alias);
  expect(await app().set({ ...change, layer: 'global' })).toMatchObject({ layer: 'global', overridden: false, backupPath: expect.stringContaining(local) });
  expect(JSON.parse(await readFile(f.path, 'utf8')).max_workers).toBe(3);
  const floor = agentShellHardFloor(f.root, layout, [options.env]);
  for (const name of ['installation', '.deckent']) expect(await floor.editDenied(f.root, `${name}/config.json`), name).toBe(true);
  expect(await floor.editDenied(f.root, 'other/config.json')).toBe(false);
});
