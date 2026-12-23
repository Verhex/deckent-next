import { atSameCostObservation } from '../support/run-cost-observation.js';
import { hostname, tmpdir, userInfo } from 'node:os';
import { createConnection } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AttemptStoreError, RunApplication } from '#engine/index.js';
import { requestLocalRuntime } from '#adapters/index.js';
import { createRun, createConfiguredRuntimeClient, startConfiguredRuntimeService } from '../../../src/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { clearConfigCache, ErrorRegistry, formatHumanError, productResourcePath } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { main } from '#surfaces/core/cli/index.js';

const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'selected', dependencies: [], acceptanceCriteria: ['exit'] }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };

async function fixture(allow = true, shutdownGraceMs = 1000, headerTimeoutMs = 1000, omit: readonly ('cancellation' | 'cancellationRuntime')[] = [], responseMaxBytes = 65536, cancel = false) {
  const project = await mkdtemp(join(tmpdir(), 'dk-svc-')); roots.push(project); const data = join(project, 'd');
  await mkdir(join(project, '.deckent'), { recursive: true }); const env = { HOME: join(project, 'h'), USERPROFILE: join(project, 'h') };
  const config: Record<string, unknown> = { layout: { root: data }, admission: {
    poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: fixtureDockerRegistry(['selected']),
  }, cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
  cancellationRuntime: { scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 1000 }, service: {
    inputMaxBytes: 65536, responseMaxBytes, maxConnections: 4, maxConcurrentRequests: 2, maxConcurrentExecutions: 1, headerTimeoutMs, shutdownGraceMs,
  } };
  for (const section of omit) delete config[section];
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify(config));
  const opened = await openConfiguredAttemptStore(project, { env }); await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: allow ? 'allow' : 'deny', restrictions: [], grants: [
    ...(allow ? [{ id: 'run', effect: 'allow', actions: ['create', 'reserve', 'inspect', ...(cancel ? ['cancel'] : [])], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
      { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
      { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
      // Result briefs follow the producing Attempt's read-output grant (alpha.30); the inspection below asserts the brief.
      { id: 'output', effect: 'allow', actions: ['read-output'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: 'all' } }] : []),
  ] }), { mode: 0o600 }); const ledgerPath = opened.path; opened.store.close();
  return { project, data, env, ledgerPath };
}

async function admit(client: ReturnType<typeof createConfiguredRuntimeClient>) {
  const command = { schemaVersion: 1 as const, commandId: 'create', scopeId: 's', runId: 'r', graph };
  const created = await client.createRun(command); const reserved = await client.reserveRunTasks({ schemaVersion: 1, commandId: 'reserve', scopeId: 's', runId: 'r', expectedRevision: 0 });
  return { command, created, reserved };
}

// BATCH-FIX 2026-10-07 CANCEL-PLACEHOLDER: `runtime serve` without cancellation limits names each missing section; the rendered text
// never shows the raw `{missing}` placeholder in either locale (S1 drill: config.json absent printed `Missing: {missing}.`).
it.skipIf(process.platform === 'win32')('requires POSIX managed storage: refuses to start without cancellation limits and names every missing section (en, tr)', async () => {
  for (const [omit, missing] of [[['cancellation', 'cancellationRuntime'], 'cancellation, cancellationRuntime'], [['cancellation'], 'cancellation'],
    [['cancellationRuntime'], 'cancellationRuntime']] as const) {
    const f = await fixture(true, 1000, 1000, omit); clearConfigCache();
    const error = await startConfiguredRuntimeService(f.project, { async onPage() {}, async onError() {} }, { env: f.env }).then(() => null, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'CANCELLATION_NOT_CONFIGURED', params: { missing } });
    for (const locale of ['en', 'tr'] as const) {
      const text = formatHumanError(error as Error, { noColor: true, locale });
      expect(text).toContain(missing); expect(text).not.toContain('{'); expect(text).toContain('`deckent init`'); expect(text).not.toContain('<id>'); // the config exists: never the first-run command
    }
  }
  // Even a producer without details shows a localized unknown rather than an uninterpolated placeholder.
  for (const locale of ['en', 'tr'] as const) {
    const text = formatHumanError(ErrorRegistry.createError('CANCELLATION_NOT_CONFIGURED'), { noColor: true, locale });
    expect(text).not.toContain('{missing}'); expect(text).toContain(locale === 'tr' ? 'bilinmiyor' : 'unknown');
    expect(text).toContain('`deckent init`'); expect(text).not.toContain('{init}');
  }
});

it.skipIf(process.platform === 'win32')('runtime serve on a fresh install without config.json names missing sections and gives the localized init next step', async () => {
  const project = await mkdtemp(join(tmpdir(), 'deckent-serve-no-config-')); roots.push(project);
  const env = { HOME: join(project, 'home'), USERPROFILE: join(project, 'home') };
  for (const locale of ['en', 'tr'] as const) {
    const output: string[] = [], errors: string[] = [];
    const code = await main(['runtime', 'serve', '--lang', locale, '--no-color'], { root: project, env, signal: new AbortController().signal,
      stdout: { write: text => { output.push(text); return true; } }, stderr: { write: text => { errors.push(text); return true; } },
      startRuntimeService: (root, observer, options) => startConfiguredRuntimeService(root, observer, options) });
    expect(code).not.toBe(0); expect(output).toEqual([]);
    const text = errors.join('');
    expect(text).toContain('CANCELLATION_NOT_CONFIGURED'); expect(text).toContain('cancellation, cancellationRuntime');
    expect(text).toContain('`deckent init`'); expect(text).not.toContain('<id>'); expect(text).not.toContain('{missing}'); // no scope is known: the guided setup asks it
    expect(text).toContain(locale === 'tr' ? 'Yeni projede' : 'For a fresh project'); // INSTALL-FLOW 577e8337: the next step names the fresh-project init and the existing-installation config choice
  }
  await expect(readFile(join(project, '.deckent/config.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(process.platform === 'win32')('requires POSIX managed storage: rejects an invalid spending account query before connecting to an absent runtime', async () => {
  const f = await fixture(), before = await readFile(f.ledgerPath);
  const client = createConfiguredRuntimeClient(f.project, { env: f.env });
  await expect(client.inspectProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'budget', budgetRevision: 0 }))
    .rejects.toMatchObject({ code: 'PROVIDER_SPEND_INVALID' });
  expect(await readFile(f.ledgerPath)).toEqual(before);
});

it.skipIf(process.platform === 'win32')('requires POSIX managed storage: rejects an invalid spending audit command before connecting to an absent runtime', async () => {
  const f = await fixture(), before = await readFile(f.ledgerPath);
  const client = createConfiguredRuntimeClient(f.project, { env: f.env });
  await expect(client.auditProviderSpendAccount({ schemaVersion: 1, commandId: 'audit', scopeId: 's', budgetId: 'budget',
    budgetRevision: 0, expectedCheckpointDigest: 'a'.repeat(64) }))
    .rejects.toMatchObject({ code: 'PROVIDER_SPEND_INVALID' });
  expect(await readFile(f.ledgerPath)).toEqual(before);
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] bounds half-open client cleanup by the service grace and releases ownership after disconnect', async () => {
  const f = await fixture(true, 25, 10000);
  const observer = { async onPage() {}, async onError() {} };
  const service = await startConfiguredRuntimeService(f.project, observer, { env: f.env });
  const socket = createConnection(service.endpoint); socket.on('error', () => undefined);
  try {
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
    socket.write(Buffer.from([0, 0]));
    await new Promise<void>(resolve => setImmediate(resolve));
    await expect(service.stop()).resolves.toMatchObject({ state: 'incomplete', remainingRequests: 0 });
    await service.done;
    const restarted = await startConfiguredRuntimeService(f.project, observer, { env: f.env });
    await restarted.stop(); await restarted.done;
  } finally {
    socket.destroy(); await service.stop(); await service.done;
  }
}, 3000);

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] serves typed create/inspect/reserve requests, enforces policy, rejects malformed input, and restarts cleanly', async () => {
  const f = await fixture(); const observer = { async onPage() {}, async onError() {} };
  const service = await startConfiguredRuntimeService(f.project, observer, { env: f.env }); const client = createConfiguredRuntimeClient(f.project, { env: f.env });
  try {
    const admitted = await admit(client);
    expect(admitted.created.admission.run.runId).toBe('r'); expect(admitted.reserved.reservation.identities).toHaveLength(1);
    const inspected = await client.inspectRun({ schemaVersion: 1, scopeId: 's', runId: 'r' });
    const { costReport, ...recorded } = inspected.run!;
    expect(atSameCostObservation(inspected.run!).costReport).toEqual({ schemaVersion: 1, scopeId: 's', runId: 'r', runRevision: recorded.revision,
      observedAtMs: 0, coverage: 'partial', withheld: 0, recommendations: [], recommendationsTruncated: false,
      attempts: [{ schemaVersion: 1, identity: admitted.reserved.reservation.identities[0], profile: { id: 'fixture-docker', version: 1 },
        model: null, effort: null, acceptance: { outcome: 'incomplete', workClass: null, profileVersion: null, policyRevision: null,
          score: null, criteria: [], ceilingReasons: [], evaluationId: null },
        axes: { cpuSeconds: null, sampledPeakBytes: null, kernelPeakBytes: null, wallMs: null, apiMoney: null, subscription: null,
          localModel: null, humanInterventions: null }, quality: { reworkCount: null, rollbackCount: null, interventionCount: null, followup: 'unknown' },
        coverage: 'partial', sampleCount: 0, gapCount: 0 }],
      summary: { acceptedTasks: 0, failedTasks: 0, unknownTasks: 1, measuredApiUsdNanos: null, measuredCpuSeconds: null,
        sampledCpuSecondsPerAcceptedTask: null, sampledPeakBytes: null, unknownApiAttempts: 1 } });
    void costReport;
    expect(recorded).toEqual({ ...admitted.reserved.reservation.run, pool: { poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, effectiveCapacity: { executionSlots: 1, inFlightSlots: 1 }, occupancy: { execution: 1, inFlight: 1 }, drift: [], waiting: [] } });
    const before = await readFile(f.ledgerPath);
    await expect(client.createRun({ ...admitted.command, schemaVersion: 99 })).rejects.toThrow();
    expect(await readFile(f.ledgerPath)).toEqual(before);
    const paths = await openConfiguredAttemptStore(f.project, { env: f.env }); const policyPath = productResourcePath(paths.layout, 'policy'); paths.store.close();
    await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'deny', restrictions: [], grants: [] }), { mode: 0o600 }); clearConfigCache();
    await expect(client.inspectRun({ schemaVersion: 1, scopeId: 's', runId: 'r' })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(startConfiguredRuntimeService(f.project, observer, { env: f.env })).rejects.toThrow();
  } finally {
    await service.stop(); await service.done;
  }
  const restarted = await startConfiguredRuntimeService(f.project, observer, { env: f.env });
  try { await expect(createConfiguredRuntimeClient(f.project, { env: f.env }).inspectRun({ schemaVersion: 1, scopeId: 's', runId: 'r' })).rejects.toMatchObject({ code: 'POLICY_DENIED' }); }
  finally { await restarted.stop(); await restarted.done; }
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] verifies cancellation after both the write reply and the detail exceed the frame', async () => {
  const f = await fixture(true, 1000, 1000, [], 1024, true);
  const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
  await createRun(f.project, { ...query, commandId: 'create', graph }, { env: f.env });
  const service = await startConfiguredRuntimeService(f.project, { onPage() {}, onError() {} }, { env: f.env });
  try {
    const send = (operation: 'inspectRun' | 'requestRunCancellation', input: unknown) => requestLocalRuntime({
      endpoint: service.endpoint, inputMaxBytes: 65536, responseMaxBytes: 1024, headerTimeoutMs: 1000, responseTimeoutMs: 5000,
      maxConnections: 4, acceptRetryDelayMs: 25, acceptRetryLimit: 3,
    }, { schemaVersion: 34, requestId: 'check', channel: 'desktop', operation, input });
    const compact = { ...query, projection: 'cancellation' };
    expect(await send('inspectRun', compact)).toMatchObject({ ok: true, result: { ...query, revision: 0, cancellationRequested: false } });
    const limited = { ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } };
    const cancel = { ...query, commandId: 'cancel', action: 'cancel', expectedRevision: 0 };
    expect(await send('requestRunCancellation', cancel)).toMatchObject(limited);
    // Even with a tight frame, a lost commit acknowledgement on replay must preserve the typed error.
    const execute = RunApplication.prototype.execute;
    const lost = vi.spyOn(RunApplication.prototype, 'execute').mockImplementationOnce(async function (this: RunApplication, ...args) {
      await execute.apply(this, args);
      throw new AttemptStoreError('ATTEMPT_STORE_OUTCOME_UNKNOWN');
    });
    try { expect(await send('requestRunCancellation', cancel)).toMatchObject({ ok: false, error: { code: 'ATTEMPT_STORE_OUTCOME_UNKNOWN' } }); }
    finally { lost.mockRestore(); }
    expect(await send('inspectRun', query)).toMatchObject(limited);
    expect(await send('inspectRun', compact)).toEqual({ schemaVersion: 34, requestId: 'check', ok: true,
      result: { ...query, revision: 1, cancellationRequested: true } });
    expect(await send('inspectRun', { ...compact, runId: 'other' })).toMatchObject({ ok: false, error: { code: 'POLICY_DENIED' } });
    expect(await send('inspectRun', { ...compact, extra: true })).toMatchObject({ ok: false });
  } finally { await service.stop(); await service.done; }
});
