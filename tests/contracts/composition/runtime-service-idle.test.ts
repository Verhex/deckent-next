import { readFile, utimes, writeFile, rename } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { createConfiguredRuntimeClient, startConfiguredRuntimeService } from '../../../src/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); clearConfigCache(); });
const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'selected', dependencies: [], acceptanceCriteria: ['exit'] }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };

/** The real service with nothing to do, and the times its cancellation, model-cancellation and reconciliation loops made a pass. */
async function idleService() {
  const project = await mkdtemp(join(tmpdir(), 'dk-idle-')), env = { HOME: join(project, 'h'), USERPROFILE: join(project, 'h') }; cleanup.push(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.deckent'), { recursive: true }); const file = join(project, '.deckent/config.json');
  await writeFile(file, JSON.stringify({ layout: { root: join(project, 'd') }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: fixtureDockerRegistry(['selected']) },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 }, cancellationRuntime: { scopeIds: ['s'], pollIntervalMs: 200, failureBackoffMs: 1000 },
    reconciliationRuntime: { scopeIds: ['s'], pollIntervalMs: 200, failureBackoffMs: 1000 }, toolchains: { update: { atStartup: false, intervalMs: 0 } } }));
  const opened = await openConfiguredAttemptStore(project, { env }); await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }], policy = productResourcePath(opened.layout, 'policy');
  const rule = (id: string, kind: string, actions: string[]) => ({ id, effect: 'allow', actions, scopes: ['s'], principals, resource: { kind, ids: 'all' } });
  await writeFile(policy, JSON.stringify({ schemaVersion: 1, revision: 'idle', restrictions: [], grants: [rule('run', 'run', ['create', 'inspect']), rule('scope', 'scope', ['inspect']), rule('pool', 'pool', ['use'])] }), { mode: 0o600 }); opened.store.close();
  await ensureConfiguredTerminalIdentity(project, 's', { env });
  const passes: Record<'cancellation' | 'model' | 'reconciliation', number[]> = { cancellation: [], model: [], reconciliation: [] }, errors: unknown[] = [];
  const service = await startConfiguredRuntimeService(project, { onPage() { passes.cancellation.push(performance.now()); }, onError(_command, error) { errors.push(error); },
    onModelCancellationPage() { passes.model.push(performance.now()); }, onReconciliationPage() { passes.reconciliation.push(performance.now()); } }, { env });
  cleanup.push(async () => { await service.stop(); await service.done; });
  const since = (time: number) => Object.values(passes).map(times => times.filter(at => at > time).length), client = createConfiguredRuntimeClient(project, { env });
  /** Every loop made a pass within `ms` of `act`. */
  const wakes = async (act: () => Promise<unknown>, ms = 1500) => { const at = performance.now(); await act(); while (since(at).includes(0)) { if (performance.now() - at > ms) throw new Error(`no pass: ${JSON.stringify(since(at))}`); await sleep(20); } };
  /** The loops have settled at their idle pace. */
  const quiet = async () => { for (let tries = 0; tries < 20; tries++) { const at = performance.now(); await sleep(1200); if (Math.max(...since(at)) <= 1) return; } throw new Error('never quiet'); };
  return { project, file, policy, client, since, wakes, quiet, errors };
}

it.skipIf(process.platform === 'win32')('requires POSIX local principal — an idle service passes rarely; a request, another process, the policy and the configuration are met at once', { timeout: 120_000 }, async () => {
  const f = await idleService(); await f.quiet();
  const from = performance.now(); await sleep(6000); expect(f.errors).toEqual([]);
  for (const count of f.since(from)) { expect(count).toBeGreaterThanOrEqual(1); expect(count).toBeLessThanOrEqual(3); } // about 30 before
  await f.wakes(async () => { const text = await readFile(f.policy, 'utf8'); await writeFile(`${f.policy}.new`, `${text}\n`, { mode: 0o600 }); await rename(`${f.policy}.new`, f.policy); }); await f.quiet();
  await f.wakes(() => utimes(f.file, new Date(), new Date())); await f.quiet();
  await f.wakes(async () => { const { store } = await openConfiguredAttemptStore(f.project, { env: { HOME: join(f.project, 'h'), USERPROFILE: join(f.project, 'h') } }); try { await store.createExecutionPool({ schemaVersion: 1, poolId: 'q', capacity: { executionSlots: 1, inFlightSlots: 1 } }); } finally { store.close(); } }); await f.quiet();
  // An open Run keeps the configured interval for as long as it is open.
  await f.wakes(() => f.client.createRun({ schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph })); const open = performance.now(); await sleep(3000); for (const count of f.since(open)) expect(count).toBeGreaterThan(5);
});
