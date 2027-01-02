import { setProjectSecret } from '#composition/core/secrets/index.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi, type TestContext } from 'vitest';
import { DockerSupervisor, GitWorkspaceBroker, openSqliteAuditStore, readLocalOsIdentity } from '#adapters/index.js';
import { AuditApplication } from '#engine/index.js';
import { AuditError } from '#domain/index.js';
import { clearConfigCache, productResourcePath, resolveGlobalConfigPaths } from '#platform/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { createConfiguredRun, inspectConfiguredRun, reserveConfiguredRunTasks } from '#composition/core/runs/index.js';
import { inspectMonitor } from '#composition/core/monitor/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { runCommand } from '#surfaces/core/cli/index.js';
import { executeConfiguredTask } from '#composition/core/execution/index.js';
import { advanceConfiguredRun } from '#composition/core/run-progression/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';

// S6 (owner 2026-10-14): the pre-dispatch secret gate on the real execution path (Git clone, predecessor patches, Docker dispatch).
const exec = promisify(execFile), roots: string[] = [];
const dockerImage = process.env.DECKENT_TEST_DOCKER_IMAGE;
const dockerIt = it.skipIf(process.platform !== 'linux' || !dockerImage);
afterEach(async () => { vi.restoreAllMocks(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const PROVIDER_TOKEN = ['sk', 'ant', 'api03', 'Qw7'.repeat(12)].join('-');

async function fixture(context: TestContext, files: Record<string, string>, secretGate?: object, mounts?: { readonly dependencies: Record<string, string | Buffer>; readonly mounts: readonly object[]; readonly workTarget?: boolean }, description = 'zero exit') {
  if (process.platform !== 'linux') context.skip('Docker execution and the private ledger are Linux-only here');
  const root = await mkdtemp(join(tmpdir(), 'worker-tree-gate-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const git = (...args: string[]) => exec('/usr/bin/git', ['-C', project, ...args]);
  await git('init', '-q'); await git('config', 'user.email', 'test@example.invalid'); await git('config', 'user.name', 'Test');
  for (const [path, content] of Object.entries(files)) { await mkdir(join(project, path, '..'), { recursive: true }); await writeFile(join(project, path), content); }
  await git('add', '--', ...Object.keys(files)); await git('commit', '-q', '-m', 'base');
  // A separate work-target checkout (the worker's clone source); without one the project root itself is the checkout.
  const target = join(root, 'target'), baseRef = 'refs/heads/deckent/base';
  if (mounts?.workTarget) { await exec('/usr/bin/git', ['clone', '-q', project, target]); await exec('/usr/bin/git', ['-C', target, 'branch', 'deckent/base']); }
  const options = { env: { HOME: home, USERPROFILE: home } }, registry = fixtureDockerRegistry(['fixture']);
  const parameters = registry.profiles[0]!.parameters;
  if (dockerImage) Object.assign(parameters, { imageId: dockerImage, argv: ['node', '-e', "process.stdout.write(require('node:fs').readFileSync('/workspace/README.md','utf8'))"] });
  const { argv: _argv, ...docker } = parameters; void _argv;
  // Host-prepared, uncommitted dependency binds (profile data, never part of the Docker execution settings).
  if (mounts) { Object.assign(parameters, { readOnlyMounts: mounts.mounts });
    for (const [path, content] of Object.entries(mounts.dependencies)) { await mkdir(join(project, path, '..'), { recursive: true }); await writeFile(join(project, path), content); } }
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1,
    // The gate over a HEAD-based checkout; a working-tree base (R9n) is the same scan of its own tree (terminal-delivery-pty-process).
    ordering: 'input-order', registry }, execution: { docker: { executable: '/usr/bin/docker', ...docker }, git: { gitExecutable: '/usr/bin/git', timeoutMs: 10000, outputBytes: 65536 }, deliveryMode: 'reference',
    ...(secretGate ? { secretGate: { schemaVersion: 1, ...secretGate } } : {}),
    ...(mounts?.workTarget ? { adoption: { targets: [baseRef] }, workTargets: { schemaVersion: 1, targets: [{ id: 't', kind: 'git', path: target, baseRef }] } } : {}) } }));
  const opened = await openConfiguredAttemptStore(project, options), store = opened.store;
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  const principal = { ...readLocalOsIdentity(), scopeIds: ['s'] }, principals = [{ issuer: principal.issuer, subject: principal.subject }];
  await writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'fixture', restrictions: [], grants: [
    { id: 'secrets', effect: 'allow', actions: ['set'], scopes: ['s'], principals, resource: { kind: 'secret', ids: 'all' } },
    { id: 'run', effect: 'allow', actions: ['create', 'reserve', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'monitor', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
    { id: 'attempt', effect: 'allow', actions: ['execute', 'evaluate', 'read-output'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: 'all' } },
    { id: 'target', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'work-target', ids: ['t'] } },
  ] }), { mode: 0o600 });
  const graph = { schemaVersion: 4 as const, revision: 1, tasks: [{ id: 'a', kind: 'fixture', dependencies: [], acceptanceCriteria: ['exit'] }],
    criterionDefinitions: [{ id: 'exit', version: 1, description, evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
  await createConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'create', graph }, options);
  const identity = (await reserveConfiguredRunTasks(project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'reserve', expectedRevision: 0 }, options)).reservation.identities[0]!;
  const auditPage = async (kind = 'worker-tree-refused') => {
    const audit = await openSqliteAuditStore(productResourcePath(opened.layout, 'ledger'), { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' });
    try { return audit.page('s', 0, 100).map(record => record.event.subject).filter(subject => subject.kind === kind); } finally { audit.close(); }
  };
  return { project, options, store, identity, auditPage, policy: productResourcePath(opened.layout, 'policy'), workspaces: productResourcePath(opened.layout, 'workspaces'), gateCache: productResourcePath(opened.layout, 'treeScanCache') };
}
const COMMITTED_SECRETS = { 'README.md': '# project\n', '.env': 'DATABASE_URL=postgres://app@db/app\n', 'deploy/server.pem': '-----BEGIN PRIVATE KEY-----\n',
  'src/client.ts': `export const key = '${PROVIDER_TOKEN}';\n` };

it('refuses a committed .env, *.pem and a key-shaped string before any dispatch: typed refusal with paths, audit, no container, clone released', async context => {
  const f = await fixture(context, COMMITTED_SECRETS);
  try {
    const execute = vi.spyOn(DockerSupervisor.prototype, 'execute'), capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile');
    const allocate = vi.spyOn(GitWorkspaceBroker.prototype, 'allocate');
    const failure = await executeConfiguredTask(f.project, f.identity, f.options).catch((error: unknown) => error) as { code: string; message: string; params: Record<string, unknown> };
    expect(failure).toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED', params: { count: 3, omitted: 0,
      paths: '.env (deny-path:.env), deploy/server.pem (deny-path:**/*.pem), src/client.ts (pattern:provider-token)' } });
    expect(failure.message).toContain('src/client.ts'); expect(JSON.stringify(failure)).not.toContain(PROVIDER_TOKEN); expect(failure.message).not.toContain(PROVIDER_TOKEN);
    // The tree was prepared (the gate scans exactly what the worker would receive) but no container, profile capture or claim followed.
    expect(allocate).toHaveBeenCalledTimes(1); expect(capture).not.toHaveBeenCalled(); expect(execute).not.toHaveBeenCalled();
    expect(await f.store.loadBoundDispatch(f.identity)).toBeNull();
    expect(await readdir(f.workspaces)).toEqual([]);
    expect((await f.store.load('s', f.identity.attemptId))!.lastObservation?.result).toEqual({ kind: 'launch-refused', code: 'WORKER_TREE_SECRET_REFUSED' });
    expect((await f.store.loadRun('s', 'r'))!.progress[0]).toMatchObject({ phase: 'failed', unresolvedEffects: false });
    const subjects = await f.auditPage();
    expect(subjects).toEqual([{ kind: 'worker-tree-refused', runId: 'r', taskId: 'a', attemptId: f.identity.attemptId, code: 'WORKER_TREE_SECRET_REFUSED', count: 3, limit: null,
      findings: [{ path: '.env', rule: 'deny-path:.env' }, { path: 'deploy/server.pem', rule: 'deny-path:**/*.pem' }, { path: 'src/client.ts', rule: 'pattern:provider-token' }] }]);
    expect(JSON.stringify(subjects)).not.toContain(PROVIDER_TOKEN);
    for (const locale of ['en', 'tr']) {
      const output: string[] = [];
      await runCommand(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], { root: f.project, env: f.options.env,
        stdout: { write(text: string) { output.push(text); } }, inspectRun: inspectConfiguredRun });
      expect(output.join('')).toContain('WORKER_TREE_SECRET_REFUSED');
      expect(output.join('')).toContain(locale === 'tr' ? 'İşçi başlamadı' : 'The worker did not start');
      expect(output.join('')).toContain('src/client.ts (pattern:provider-token)');
      expect(output.join('')).not.toContain(PROVIDER_TOKEN);
    }
    const policy = await readFile(f.policy, 'utf8');
    await writeFile(f.policy, policy.replace(',"read-output"', '').replace('"fixture"', '"restricted"'));
    const restricted = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
    expect(JSON.stringify(restricted)).not.toContain('src/client.ts');
    await writeFile(f.policy, policy);
    // Permanent: the closed attempt is never started again and nothing is rewritten.
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    expect(capture).not.toHaveBeenCalled(); expect(await f.auditPage()).toHaveLength(1);
  } finally { f.store.close(); }
});

it('checks a newly declared project value before handoff and in the job view and checkout, even on allowed paths', async context => {
  const value = 'synthetic-invoice-payment', capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile').mockRejectedValue(new Error('unexpected dispatch'));
  for (const inWork of [true, false]) {
    const f = await fixture(context, { 'bill.txt': inWork ? 'invoice' : value }, { allowPatternPaths: ['bill.txt'] }, undefined, inWork ? value : 'invoice');
    try {
      await setProjectSecret(f.project, 's', 'ERP_KEY', value, f.options, { attest: async () => true });
      await writeFile(join(f.project, '.deck'), 'invalid');
      await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'DECK_FILE_INVALID' });
      expect(capture).not.toHaveBeenCalled();
      await writeFile(join(f.project, '.deck'), 'DECK_FORMAT=1\nERP_KEY=project\n');
      const failure = await executeConfiguredTask(f.project, f.identity, f.options).catch((error: unknown) => error);
      expect.soft(failure).toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED', params: { paths: expect.stringContaining((inWork ? 'criterionDefinitions[0].description' : 'bill.txt') + ' (known-secret)') } });
      const view = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
      expect.soft(JSON.stringify([view, failure, await f.auditPage()]).includes(value)).toBe(false);
    } finally { f.store.close(); }
  }
  expect(capture.mock.calls.length).toBe(0);
});
it('masks a joined secret in a previously recorded refusal path during inspection', async context => {
  const f = await fixture(context, { 'blocked.pem': 'blocked' });
  try {
    // The current filesystem scanner escapes controls. Exercise a stored finding with the original control.
    const record = AuditApplication.prototype.record;
    vi.spyOn(AuditApplication.prototype, 'record').mockImplementationOnce(function (this: AuditApplication, input) {
      const event = input as import('#domain/index.js').AuditEvent;
      if (event.subject.kind !== 'worker-tree-refused') throw new Error('expected worker refusal');
      return record.call(this, { ...event, subject: { ...event.subject, findings: [{ path: 'sample\u0007value.pem', rule: 'deny-path:**/*.pem' }] } });
    });
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED' });
    const installation = resolveGlobalConfigPaths(f.options.env).platformPath;
    await mkdir(dirname(installation), { recursive: true, mode: 0o700 });
    await writeFile(installation, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:INVOICE' } } }), { mode: 0o600 });
    clearConfigCache();
    const view = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, { ...f.options, secretResolver: async () => 'samplevalue' });
    expect(view.run?.tasks[0]?.resultBrief?.secretRefusal?.paths).toBe('[REDACTED] (deny-path:**/*.pem)');
  } finally { f.store.close(); }
});

it('stops a stored criterion that became a configured secret and hides it in the job view', async context => {
  const value = 'retained-invoice-fixture', f = await fixture(context, { 'README.md': 'business' }, undefined, undefined, value);
  try {
    const installation = resolveGlobalConfigPaths(f.options.env).platformPath;
    await mkdir(dirname(installation), { recursive: true, mode: 0o700 });
    await writeFile(installation, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:INVOICE' } } }), { mode: 0o600 });
    clearConfigCache();
    const options = { ...f.options, secretResolver: async () => value };
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile').mockRejectedValue(new Error('unexpected dispatch'));
    const failure = await executeConfiguredTask(f.project, f.identity, options).catch((error: unknown) => error);
    expect.soft(capture).not.toHaveBeenCalled();
    expect.soft(failure).toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED', params: { paths: 'criterionDefinitions[0].description (known-secret)' } });
    const view = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, options);
    expect(JSON.stringify([view, failure, await f.auditPage()]).includes(value)).toBe(false);
    expect(JSON.stringify(view)).toContain('criterionDefinitions[0].description (known-secret)');
  } finally { f.store.close(); }
});

it('refuses a value configured in deckent that only the Git history still holds, before any dispatch', async context => {
  const value = `history-${'q'.repeat(20)}-value`, f = await fixture(context, { 'README.md': '# project\n', 'old.txt': `${value}\n` });
  try {
    await exec('/usr/bin/git', ['-C', f.project, 'rm', '-q', '--', 'old.txt']); await exec('/usr/bin/git', ['-C', f.project, 'commit', '-q', '-m', 'removed']);
    const installation = resolveGlobalConfigPaths(f.options.env).platformPath; await mkdir(dirname(installation), { recursive: true, mode: 0o700 });
    await writeFile(installation, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:HISTORY_FIXTURE' } } }), { mode: 0o600 }); clearConfigCache();
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile'), id = (await exec('/usr/bin/git', ['-C', f.project, 'rev-parse', 'HEAD~1:old.txt'])).stdout.trim();
    const failure = await executeConfiguredTask(f.project, f.identity, { ...f.options, secretResolver: async () => value }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED', params: { count: 1, paths: `.git/objects/${id} (known-secret)` } });
    expect(JSON.stringify([failure, await f.auditPage()])).not.toContain(value);
    expect(capture).not.toHaveBeenCalled(); expect(await readdir(f.workspaces)).toEqual([]);
  } finally { f.store.close(); }
});

it('run progression (the autonomous path) is refused the same way: one attempt, no container, task failed', async context => {
  const f = await fixture(context, COMMITTED_SECRETS);
  try {
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile'), signal = new AbortController().signal, query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
    const codes: string[] = [];
    for (let turn = 0; turn < 3; turn++) await advanceConfiguredRun(f.project, query, signal, f.options).catch((error: { code?: string }) => { codes.push(error.code ?? 'unknown'); });
    expect(codes).toEqual(['WORKER_TREE_SECRET_REFUSED']); expect(capture).not.toHaveBeenCalled(); expect(await readdir(f.workspaces)).toEqual([]);
    expect((await f.store.loadRun('s', 'r'))!.progress[0]).toMatchObject({ phase: 'failed' }); expect(await f.auditPage()).toHaveLength(1);
  } finally { f.store.close(); }
});

it('fails closed with its own reason when the scan cannot finish within its bounds', async context => {
  const f = await fixture(context, { 'README.md': '# project\n', 'data/dump.sql': 'x'.repeat(4096) }, { maxFileBytes: 1024 });
  try {
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile');
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'WORKER_TREE_SCAN_INCOMPLETE',
      params: { limit: 'maxFileBytes', observed: 4096, bound: 1024 } });
    expect(capture).not.toHaveBeenCalled(); expect(await readdir(f.workspaces)).toEqual([]);
    expect((await f.store.load('s', f.identity.attemptId))!.lastObservation?.result).toEqual({ kind: 'launch-refused', code: 'WORKER_TREE_SCAN_INCOMPLETE' });
    expect(await f.auditPage()).toMatchObject([{ kind: 'worker-tree-refused', code: 'WORKER_TREE_SCAN_INCOMPLETE', count: 0, findings: [], limit: 'file-bytes' }]);
  } finally { f.store.close(); }
});

it('no audit, no closure: an unrecordable refusal leaves the attempt open and undispatched, and the next turn records and closes it', async context => {
  const f = await fixture(context, COMMITTED_SECRETS);
  try {
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile');
    const record = vi.spyOn(AuditApplication.prototype, 'record').mockImplementationOnce(() => { throw new AuditError('AUDIT_UNAVAILABLE'); });
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect((await f.store.load('s', f.identity.attemptId))!.lastObservation).toBeNull();
    expect(capture).not.toHaveBeenCalled(); expect(await readdir(f.workspaces)).toEqual([]); expect(await f.auditPage()).toEqual([]);
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED' });
    expect(record).toHaveBeenCalledTimes(2); expect(capture).not.toHaveBeenCalled(); expect(await f.auditPage()).toHaveLength(1);
    expect((await f.store.load('s', f.identity.attemptId))!.lastObservation?.result).toEqual({ kind: 'launch-refused', code: 'WORKER_TREE_SECRET_REFUSED' });
  } finally { f.store.close(); }
});

it('passes a tree whose only hits are acknowledged (fixture patterns, a settings-only .npmrc) on to the supervisor unchanged', async context => {
  const f = await fixture(context, { 'README.md': '# project\n', '.npmrc': 'engine-strict=true\n', 'tests/fixture.ts': `export const fake = '${PROVIDER_TOKEN}';\n` },
    { allowPatternPaths: ['tests/**'], acknowledgedDenyPaths: ['.npmrc'] });
  try {
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile').mockRejectedValue(Object.assign(new Error('reached the supervisor'), { code: 'FIXTURE_REACHED' }));
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toBeTruthy();
    expect(capture).toHaveBeenCalledTimes(1); expect(await f.auditPage()).toEqual([]);
    // Owner 2026-10-15: every lifted hit is audited with the exact config entry that lifted it, and shown on the Run card.
    const entries = [{ path: '.npmrc', rule: 'deny-path:**/.npmrc', by: 'acknowledgedDenyPaths:.npmrc' },
      { path: 'tests/fixture.ts', rule: 'pattern:provider-token', by: 'allowPatternPaths:tests/**' }];
    expect(await f.auditPage('worker-tree-excluded')).toEqual([{ kind: 'worker-tree-excluded', runId: 'r', taskId: 'a', attemptId: f.identity.attemptId, count: 2, entries }]);
    expect(JSON.stringify(await f.auditPage('worker-tree-excluded'))).not.toContain(PROVIDER_TOKEN);
    const inspected = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
    expect(inspected.run!.tasks[0]!.configExclusions).toEqual({ count: 2, entries });
    for (const [locale, heading] of [['en', 'Excluded by config: 2 path(s)'], ['tr', 'Yapılandırmayla hariç: 2 yol']] as const) {
      const output: string[] = [];
      await runCommand(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], { root: f.project, env: f.options.env, stdout: { write(text: string) { output.push(text); } },
        inspectRun: inspectConfiguredRun });
      expect(output.join('')).toContain(heading); expect(output.join('')).toContain('tests/fixture.ts (pattern:provider-token)'); expect(output.join('')).toContain('allowPatternPaths:tests/**');
    }
    const monitor = (await loadMonitorSurface()).buildMonitorView(await inspectMonitor(f.project, f.options), 'en', true).tabs.runs
      .flatMap(block => block.kind === 'table' ? block.rows : []).flatMap(row => row.detail().map(line => line.map(item => item.text).join(''))).join('\n');
    expect(monitor).toContain('excluded by config: 2 path(s)'); expect(monitor).toContain('.npmrc (deny-path:**/.npmrc) — lifted by acknowledgedDenyPaths:.npmrc');
  } finally { f.store.close(); }
});

it('passes a declared dependency tree outside the checkout with a 20 MB native binding and third-party fixtures as audited exceptions on the Run card; an .npmrc there still refuses; inside the checkout it keeps the normal rules', async context => {
  const binding = Buffer.alloc(20 * 1024 * 1024, 0x41); binding.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]);
  const userinfo = ['https://', 'fixture-user', ':', 'fixture-pass', '@example.invalid'].join('');
  const dependencies = { 'deps/.package-lock.json': '{"lockfileVersion":3}\n', 'deps/native/binding.node': binding, 'deps/zod/tests/string.test.ts': `parse("${userinfo}");\n` };
  const mounts = [{ source: 'deps', target: '/deps', dependencyTree: { lockfile: '.package-lock.json' } }];
  // Astra 2867: the project's own `bin/` binds as before beside the product's `bin` resource (guarded by its absolute path, never `<cwd>/bin`).
  const f = await fixture(context, { 'README.md': '# project\n' }, undefined, { dependencies: { ...dependencies, 'bin/tool': '#!/bin/sh\n' }, mounts: [...mounts, { source: 'bin', target: '/tools' }], workTarget: true });
  try {
    const capture = vi.spyOn(DockerSupervisor.prototype, 'captureProfile').mockRejectedValue(Object.assign(new Error('reached the supervisor'), { code: 'FIXTURE_REACHED' }));
    await expect(executeConfiguredTask(f.project, f.identity, f.options)).rejects.toBeTruthy();
    expect(capture).toHaveBeenCalledTimes(1); expect(await f.auditPage()).toEqual([]);
    expect((capture.mock.contexts[0] as unknown as { options: { readOnlyMounts?: unknown } }).options.readOnlyMounts).toContainEqual({ source: join(f.project, 'bin'), target: '/tools' });
    const digest = createHash('sha256').update(binding).digest('hex'), by = 'dependencyTree:/deps';
    const entries = [{ path: 'deps/native/binding.node', rule: `native-binary:elf:sha256=${digest}`, by }, { path: 'deps/zod/tests/string.test.ts', rule: 'pattern:url-userinfo', by }];
    expect(await f.auditPage('worker-tree-excluded')).toEqual([{ kind: 'worker-tree-excluded', runId: 'r', taskId: 'a', attemptId: f.identity.attemptId, count: 2, entries }]);
    expect((await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.tasks[0]!.configExclusions).toEqual({ count: 2, entries });
    // The tree's pattern results are kept as product data for the next dispatch.
    expect(await readdir(f.gateCache)).toHaveLength(1);
  } finally { f.store.close(); }
  const refused = await fixture(context, { 'README.md': '# project\n' }, undefined, { dependencies: { ...dependencies, 'deps/zod/.npmrc': '//registry.npmjs.org/:_authToken=fixture-value\n' }, mounts, workTarget: true });
  try {
    await expect(executeConfiguredTask(refused.project, refused.identity, refused.options)).rejects.toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED',
      params: { count: 1, paths: 'deps/zod/.npmrc (deny-path:**/.npmrc)' } });
  } finally { refused.store.close(); }
  // Without a separate work target the project root is the checkout: a declared bind inside it keeps the normal rules (20 MB → unscannable).
  const inCheckout = await fixture(context, { 'README.md': '# project\n' }, undefined, { dependencies, mounts });
  try {
    await expect(executeConfiguredTask(inCheckout.project, inCheckout.identity, inCheckout.options)).rejects.toMatchObject({ code: 'WORKER_TREE_SCAN_INCOMPLETE', params: { limit: 'maxFileBytes' } });
    expect(await inCheckout.auditPage('worker-tree-excluded')).toEqual([]);
  } finally { inCheckout.store.close(); }
}, 60_000);

dockerIt('dispatches a clean project unchanged through a real container', async context => {
  const f = await fixture(context, { 'README.md': 'clean project\n', 'src/index.ts': 'export const answer = 42;\n' });
  try {
    const result = await executeConfiguredTask(f.project, f.identity, f.options);
    expect(result.execution).toMatchObject({ status: 'terminal', outputRecorded: true });
    expect((await f.store.loadBoundDispatch(f.identity))?.terminal).toMatchObject({ exitCode: 0 });
    expect(await f.auditPage()).toEqual([]);
  } finally { f.store.close(); }
}, 60_000);
