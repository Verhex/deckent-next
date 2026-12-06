import { hostname, userInfo } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runConfiguredCancellationRuntime } from '../../../src/index.js';
import { openConfiguredAttemptStore, publishConfiguredIdentities } from '../support/configured-open.js';
import { clearConfigCache } from '#platform/index.js';
import * as platform from '#platform/index.js';
import * as runs from '#composition/core/runs/index.js';
import * as invocations from '#composition/core/model-invocation/index.js';
import { prepareConfiguredCancellationRuntime, prepareConfiguredReconciliationRuntime, prepareConfiguredModelCancellationRuntime } from '#composition/core/runtime/index.js';
import { ModelInvocationControllers } from '#engine/index.js';
import { FileInstallationIdentityStore, FileProjectIdentityStore } from '#adapters/index.js';
import * as adapters from '#adapters/index.js';
import { agentShellHardFloor, agentWorkspaceDeny, createWorkspaceScope, isWriteApprovalFloored, type ShellSandboxLayout } from '#adapters/index.js';
import { resolveBubblewrapView } from '#adapters/core/shell-sandbox-bwrap/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { CONFIG_FIELDS } from '#platform/core/config-fields/index.js';
import { firstRunPolicyTemplate, mcpPrincipalRef } from '#domain/index.js';
import { readLocalOsIdentity } from '#adapters/index.js';
import { prepareProductFile, productResourcePath, resolveProductLayout, withBackgroundWrites } from '#platform/index.js';
import { startBackupSchedule } from '#composition/core/backup/index.js';
import { acquireConfiguredWorkerImage, startToolchainRefresh } from '#composition/core/toolchains/index.js';
import { prepareConfiguredRunRuntime } from '#composition/core/run-progression/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(policy = true, pollIntervalMs = 1000) {
  const project = await mkdtemp(join(tmpdir(), 'deckent-runtime-host-')); roots.push(project); const data = join(project, 'data');
  await mkdir(join(project, '.deckent'), { recursive: true }); const env = { HOME: join(project, 'home'), USERPROFILE: join(project, 'home') };
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, cancellation: {
    maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 2, retryDelayMs: 1, claimTtlMs: 1,
  }, cancellationRuntime: { scopeIds: ['s'], pollIntervalMs, failureBackoffMs: 1000 },
  reconciliationRuntime: { scopeIds: ['s'], pollIntervalMs, failureBackoffMs: 1000 } }));
  const opened = await openConfiguredAttemptStore(project, { env }); opened.store.close();
  const grants = policy ? [{ id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'],
    principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], resource: { kind: 'scope', ids: ['s'] } }] : [];
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'runtime', restrictions: [], grants }), { mode: 0o600 });
  return { project, env };
}
const established = (f: Awaited<ReturnType<typeof fixture>>) => publishConfiguredIdentities(f.project, { env: f.env });

it.skipIf(process.platform === 'win32')('requires POSIX local principal — hosts only configured trusted scopes and awaits an observed empty recovery page', async () => {
  const f = await fixture(); await established(f); const controller = new AbortController(); const pages: unknown[] = [];
  await runConfiguredCancellationRuntime(f.project, { signal: controller.signal, observer: {
    async onPage(command, result) { pages.push({ command, result }); controller.abort(); }, async onError() { throw new Error('unexpected-error'); },
  } }, { env: f.env });
  expect(pages).toEqual([{ command: { schemaVersion: 1, scopeId: 's', afterAttemptId: null }, result: {
    schemaVersion: 1, scopeId: 's', nextAfterAttemptId: null, outcomes: [],
  } }]);
});

it.skipIf(process.platform === 'win32')('requires POSIX local principal — delivers sanitized recovery failures to the observer and stops on abort', async () => {
  const f = await fixture(false); const controller = new AbortController(); const errors: { code?: string; message: string }[] = [];
  await runConfiguredCancellationRuntime(f.project, { signal: controller.signal, observer: {
    async onPage() { throw new Error('unexpected-page'); },
    async onError(_command, error) { errors.push({ code: error.code, message: error.message }); controller.abort(); },
  } }, { env: f.env });
  expect(errors).toEqual([{ code: 'POLICY_DENIED', message: expect.any(String) }]);
  expect(errors[0]!.message).not.toContain(f.project);
});

it('keeps runtime scope and timing defaults and rejects an empty trusted scope list', () => {
  const schema = CONFIG_FIELDS.cancellationRuntime.schema;
  expect(schema.parse(null)).toBeNull();
  expect(schema.parse({ scopeIds: ['s'] })).toEqual({ scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 5000 });
  expect(() => schema.parse({ scopeIds: [] })).toThrow();
});


it.skipIf(process.platform === 'win32').each(['cancellation', 'reconciliation', 'model-cancellation'] as const)('requires POSIX local principal — uses elapsed time for configured %s failure backoff while the wall floor stalls', async kind => {
  const f = await fixture(true, 1), controller = new AbortController();
  let wallMs = 10000, failures = 0;
  const elapsed = [0, 0, 500, 1000, 1000];
  const floor = new platform.SystemTrustedClock(() => wallMs);
  vi.spyOn(platform, 'SystemTrustedClock').mockImplementation(function () {
    return { sample: () => {
      const monotonicMs = elapsed.shift(); if (monotonicMs === undefined) throw new Error('BACKOFF_DID_NOT_ADVANCE');
      const result = { wallMs: floor.sample().wallMs, monotonicMs }; wallMs = 8000; return result;
    } };
  } as never);
  const unavailable = async () => { throw new Error('UNAVAILABLE'); };
  vi.spyOn(runs, 'recoverConfiguredCancellations').mockImplementation(unavailable);
  vi.spyOn(runs, 'recoverConfiguredReconciliation').mockImplementation(unavailable);
  vi.spyOn(invocations, 'recoverConfiguredModelCancellations').mockImplementation(unavailable);
  const observer = { onPage() { throw new Error('UNEXPECTED_PAGE'); }, onError() { if (++failures === 2) controller.abort(); } };
  const options = { env: f.env };
  const prepared = kind === 'cancellation' ? await prepareConfiguredCancellationRuntime(f.project, observer, options)
    : kind === 'reconciliation' ? await prepareConfiguredReconciliationRuntime(f.project, observer, options)
      : await prepareConfiguredModelCancellationRuntime(f.project, new ModelInvocationControllers(1), observer, options);
  await prepared.run(controller.signal);
  // Failure at elapsed 0; no retry at 500; retry at the original 1000-ms boundary despite a 2-s wall step.
  expect(failures).toBe(2); expect(elapsed).toEqual([]);
});

/** Moves the project folder the first time its identity is read once `armed()` holds: inside the pass, after its config and policy loaded. */
function moveAtIdentityRead(project: string, armed: () => boolean = () => true) {
  const moved = `${project}-moved`, read = FileProjectIdentityStore.prototype.read; roots.push(moved);
  vi.spyOn(FileProjectIdentityStore.prototype, 'read').mockImplementation(async function (this: FileProjectIdentityStore) {
    if (armed() && !existsSync(moved)) await rename(project, moved);
    return read.call(this);
  });
  return moved;
}
/** A configured Run 'r' with one due task, its data root outside the project (the project identity stays in the project folder). */
async function runFixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-vacated-step-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), options = { env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') } };
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order',
    registry: fixtureDockerRegistry(['fixture']) } }));
  const opened = await openConfiguredAttemptStore(project, options);
  await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } }); opened.store.close();
  const me = readLocalOsIdentity(), principals = [{ issuer: me.issuer, subject: me.subject }, mcpPrincipalRef({ ...me, scopeIds: ['s'] })];
  const grant = (id: string, kind: string, actions: string[], ids: string[] | 'all') => ({ id, effect: 'allow', actions, scopes: ['s'], principals, resource: { kind, ids } });
  await writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'step', restrictions: [], grants: [grant('run', 'run', ['create', 'reserve', 'inspect', 'cancel'], ['r']),
    grant('scope', 'scope', ['inspect'], ['s']), grant('pool', 'pool', ['use'], ['p']), grant('attempt', 'attempt', ['execute', 'evaluate', 'read-output'], 'all')] }), { mode: 0o600 });
  await runs.createConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'create', graph: { schemaVersion: 4, revision: 1,
    tasks: [{ id: 'a', kind: 'fixture', dependencies: [], acceptanceCriteria: ['exit'] }],
    criterionDefinitions: [{ id: 'exit', version: 1, description: 'zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] } }, options);
  return { project, options };
}
/** A project on the default data root (inside the project folder) whose global settings turn on the daily backup and the Docker toolchain refresh. */
async function maintenanceFixture() {
  const base = await mkdtemp(join(tmpdir(), 'deckent-vacated-maintenance-')); roots.push(base);
  const project = join(base, 'project'), global = join(base, 'global');
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }); await mkdir(global, { mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), '{}', { mode: 0o600 });
  await writeFile(join(global, 'config.json'), JSON.stringify({ backup: { schedule: 'daily', retention: 3 }, service: { identity: { scopeId: 's', serviceId: 'svc' } },
    execution: { docker: { executable: 'docker', imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 2147483648, pids: 128, cpus: 2, logMaxSizeKiB: 1024, logMaxFiles: 2,
      tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 } } }), { mode: 0o600 });
  const options = { env: { HOME: join(base, 'home'), USERPROFILE: join(base, 'home'), DECKENT_GLOBAL_HOME: global, BACKUP_PASSPHRASE: 'CANARY-vacated-passphrase-0123', PATH: process.env.PATH ?? '/usr/bin' } };
  await publishConfiguredIdentities(project, options);
  return { project, options };
}
/** A project on the default data root with the daily backup on and everything a backup set needs (policy, key, ledger). */
async function backupFixture() {
  const base = await mkdtemp(join(tmpdir(), 'deckent-vacated-backup-')); roots.push(base);
  const project = join(base, 'project'), layout = resolveProductLayout({ projectRoot: project });
  await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ backup: { schedule: 'daily', retention: 3 }, service: { identity: { scopeId: 'scope', serviceId: 'backup-host' } } }), { mode: 0o600 });
  const options = { env: { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global'), BACKUP_PASSPHRASE: 'CANARY-vacated-passphrase-0123' } };
  await publishConfiguredIdentities(project, options); await openLocalIntegrityAuthority(layout, 'authority.key', true);
  const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: readLocalOsIdentity(), readToolNames: ['read_file'], scratchToolNames: ['write_scratch'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['edit_file', 'run_shell'], writeOperationId: 'workspace.file.write', shellOperationId: 'shell.execute',
    proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  await writeFile(await prepareProductFile(layout, 'policy'), JSON.stringify(template.policy)); await writeFile(await prepareProductFile(layout, 'bindings'), JSON.stringify(template.bindings));
  openSqliteLedger(await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }).close();
  return { project, options };
}
const offline = async () => { throw new Error('offline fixture'); };
/** Each background pass of a running service, with the project folder moved away at its own point; every one returns the codes it reported. */
const vacated = {
  // The folder moves after the poll admitted its scope and before it reads the project identity; the next poll starts with the folder gone.
  async cancellation() { return entryLoop('cancellation'); },
  async 'model-cancellation'() { return entryLoop('model-cancellation'); },
  // A Run step already started by the loop: the folder moves inside the nested reservation, after its config and policy loaded.
  async 'Run step'() {
    const f = await runFixture(), reserve = runs.reserveConfiguredRunTasks, controller = new AbortController(), codes: string[] = [];
    let nested = false;
    vi.spyOn(runs, 'reserveConfiguredRunTasks').mockImplementation((...args) => { nested = true; return reserve(...args); });
    const moved = moveAtIdentityRead(f.project, () => nested);
    const loop = await prepareConfiguredRunRuntime(f.project, { onRun: () => { controller.abort(); }, onError: (_query, error) => { codes.push(error.code); controller.abort(); } }, work => work(), f.options);
    await loop.run(controller.signal);
    expect(existsSync(moved)).toBe(true);
    return { project: f.project, codes };
  },
  // The daily backup passed its checks and chose its set; the folder moves just before the set's own folder is prepared.
  async 'backup set'() {
    const f = await backupFixture(), moved = `${f.project}-moved`, check = FileInstallationIdentityStore.assertTransferAllowed.bind(FileInstallationIdentityStore);
    const controller = new AbortController(), codes: (string | null)[] = []; roots.push(moved);
    vi.spyOn(FileInstallationIdentityStore, 'assertTransferAllowed').mockImplementation(async layout => {
      const fromSet = new Error().stack?.includes('createBackupSet') ?? false;
      await check(layout);
      if (fromSet && !existsSync(moved)) await rename(f.project, moved);
    });
    await startBackupSchedule(f.project, f.options, controller.signal, { onBackup(event) { codes.push(event.code); controller.abort(); } });
    expect(existsSync(moved)).toBe(true);
    return { project: f.project, codes };
  },
  // Image acquisition records that an earlier service instance's acquisition was interrupted; the folder moves after that record was read.
  async 'image acquisition'() {
    const base = await mkdtemp(join(tmpdir(), 'deckent-vacated-image-')), project = join(base, 'project'), home = join(project, '.deckent/workspaces/toolchains');
    const moved = `${project}-moved`, read = adapters.readWorkerImageState, at = new Date().toISOString(), codes: string[] = []; roots.push(base, moved);
    await mkdir(home, { recursive: true, mode: 0o700 }); await writeFile(join(project, '.deckent/config.json'), '{}', { mode: 0o600 });
    await writeFile(join(home, 'worker-image-state.json'), JSON.stringify({ schemaVersion: 1, revision: 1, instanceId: 'earlier', consentId: 'consent', phase: 'requested', step: null,
      startedAt: at, lastProgressAt: at, expiresAt: at, daemonId: null, images: [], code: null, context: null }), { mode: 0o600 });
    vi.spyOn(adapters, 'readWorkerImageState').mockImplementation(async (...args) => { const state = await read(...args); if (!existsSync(moved)) await rename(project, moved); return state; });
    await withBackgroundWrites(project, () => acquireConfiguredWorkerImage(project, { env: { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global') } }, { instanceId: 'current' }))
      .catch((error: { code: string }) => { codes.push(error.code); });
    expect(existsSync(moved)).toBe(true);
    return { project, codes };
  },
  // A local CLI worker's sandbox view is laid out while the project is there; the project moves before its state roots are sealed.
  async 'worker preparation'() {
    const base = await mkdtemp(join(tmpdir(), 'deckent-vacated-worker-')), project = join(base, 'project'), moved = `${project}-moved`; roots.push(base, moved);
    const environment = { HOME: join(base, 'home'), PATH: '/usr/bin:/bin', DECKENT_GLOBAL_HOME: join(base, 'global') };
    await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }); await mkdir(environment.HOME, { mode: 0o700 }); await writeFile(join(project, '.deckent/config.json'), '{}');
    const product = resolveProductLayout({ projectRoot: project });
    const layout: ShellSandboxLayout = { project: await createWorkspaceScope(project, agentWorkspaceDeny(project, product, false)), scratchDir: join(base, 'scratch'),
      writeFloor: isWriteApprovalFloored, repositoryWritable: false, hardFloor: agentShellHardFloor(project, product, [environment]) };
    await rename(project, moved);
    const view = await withBackgroundWrites(project, () => resolveBubblewrapView(layout, environment, {}, { floorReadOnly: true }));
    return { project, codes: [view.ok ? 'view built' : 'refused'] };
  },
  // A new daily backup and a new toolchain refresh pass start after the folder moved, both turned on by the global settings.
  async 'maintenance passes'() {
    const f = await maintenanceFixture(), codes: (string | null)[] = [], backup = new AbortController(), refresh = new AbortController();
    await rename(f.project, `${f.project}-moved`); roots.push(`${f.project}-moved`); clearConfigCache();
    await startBackupSchedule(f.project, f.options, backup.signal, { onBackup(event) { codes.push(event.code); backup.abort(); } });
    let refreshed!: () => void; const reported = new Promise<void>(resolve => { refreshed = resolve; });
    const handle = startToolchainRefresh(f.project, f.options, { onToolchainRefresh(event) { codes.push(event.code); refreshed(); } }, refresh.signal, { fetcher: offline, runner: offline });
    await reported; refresh.abort(); await handle.done.catch(() => undefined);   // image acquisition's own watch of the vacated folder may end with ENOENT
    return { project: f.project, codes };
  },
};
async function entryLoop(kind: 'cancellation' | 'model-cancellation') {
  const f = await fixture(); await established(f); moveAtIdentityRead(f.project);
  let controller = new AbortController(); const codes: string[] = [];
  const observer = { onPage() { controller.abort(); }, onError(_command: unknown, error: { code: string }) { codes.push(error.code); controller.abort(); } };
  const prepared = kind === 'cancellation' ? await prepareConfiguredCancellationRuntime(f.project, observer, { env: f.env })
    : await prepareConfiguredModelCancellationRuntime(f.project, new ModelInvocationControllers(1), observer, { env: f.env });
  await prepared.run(controller.signal);
  controller = new AbortController(); await prepared.run(controller.signal);
  return { project: f.project, codes };
}
const reported = { cancellation: ['PROJECT_IDENTITY_UNAVAILABLE', 'POLICY_UNAVAILABLE'], 'model-cancellation': ['PROJECT_IDENTITY_UNAVAILABLE', 'POLICY_UNAVAILABLE'],
  'Run step': ['PROJECT_IDENTITY_UNAVAILABLE'], 'backup set': ['BACKUP_AUDIT_UNAVAILABLE'], 'image acquisition': ['MANAGED_FILE_MISSING'], 'worker preparation': ['refused'], 'maintenance passes': ['PROJECT_IDENTITY_UNAVAILABLE', 'PROJECT_IDENTITY_UNAVAILABLE'] };

it.skipIf(process.platform === 'win32').each(Object.keys(vacated) as (keyof typeof vacated)[])('requires POSIX local principal — the %s of a running service creates nothing at a vacated project path and reports it', async kind => {
  const { project, codes } = await vacated[kind]();
  expect(existsSync(project)).toBe(false);
  expect(codes).toEqual(reported[kind]);
});
