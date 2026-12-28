import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { DeckentError } from '#platform/index.js';
import { proposalFixture } from '../support/run-proposal.js';

const mocked = vi.hoisted(() => ({ busy: 0, calls: 0, retryAfterMs: 5, versions: [] as number[], skew: 0, sent: [] as string[], /** undefined: the real one of a run from source; null: a program that names no build. */ build: undefined as string | null | undefined }));
vi.mock('#platform/index.js', async importOriginal => { const actual = await importOriginal<typeof import('#platform/index.js')>();
  return { ...actual, readRunningBuild: () => mocked.build === undefined ? actual.readRunningBuild() : mocked.build === null ? null : { sourceTreeSha256: mocked.build, sourceCommit: null } }; });
vi.mock('#adapters/index.js', async importOriginal => {
  const actual = await importOriginal<typeof import('#adapters/index.js')>();
  return { ...actual, requestLocalRuntime: async (...args: Parameters<typeof actual.requestLocalRuntime>) => {
    mocked.calls++; mocked.sent.push(args[1].operation);
    if (mocked.skew) {
      mocked.versions.push(args[1].schemaVersion);
      // The last published service (v32) closes a newer envelope unanswered; v33 and v34 name their version.
      // It answers its own describe and the one before it; every later service refuses the latter by name.
      if (mocked.skew === 32 && Number(args[1].schemaVersion) === 31) return { schemaVersion: 31, requestId: args[1].requestId, ok: true, result: {} } as never;
      if (args[1].schemaVersion !== mocked.skew && mocked.skew < 33) throw new actual.LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT');
      if (args[1].schemaVersion !== mocked.skew) return { schemaVersion: args[1].schemaVersion, requestId: args[1].requestId, ok: false,
        error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', category: 'error', params: { client: args[1].schemaVersion, service: mocked.skew } } } as never;
    }
    if (mocked.busy > 0) {
      mocked.busy--;
      return { schemaVersion: args[1].schemaVersion, requestId: args[1].requestId, ok: false,
        error: { code: 'RUNTIME_SERVICE_BUSY', category: 'error', params: { retryAfterMs: mocked.retryAfterMs } } } as never;
    }
    return actual.requestLocalRuntime(...args);
  } };
});
/** The question before a delivery card is recorded by the service only for a job with a permit. */
vi.mock('#composition/core/workspace-patch/index.js', async original => ({ ...await original<typeof import('#composition/core/workspace-patch/index.js')>(), configuredRunCarriesPermit: async () => true }));
const { createConfiguredRuntimeClient, startConfiguredRuntimeService } = await import('../../../src/index.js');
const { configuredTargetQueueTerminal, inspectRuntimeServiceBuild } = await import('#composition/core/runtime-service/index.js');
const { ensureConfiguredRuntimeService } = await import('#composition/core/cli/index.js');
const { prepareProviderSecret } = await import('#composition/core/model-connect/index.js');
const { clearConfigCache } = await import('#platform/index.js');

const roots: string[] = [];
afterEach(async () => { clearConfigCache(); mocked.busy = 0; mocked.calls = 0; mocked.skew = 0; mocked.versions = []; mocked.sent = []; mocked.build = undefined; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(busyRetryLimit: number) {
  const project = await mkdtemp(join(tmpdir(), 'dk-busy-')); roots.push(project);
  await mkdir(join(project, '.deckent'), { recursive: true });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: join(project, 'd') },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
    cancellationRuntime: { scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 1000 }, service: {
    inputMaxBytes: 65536, responseMaxBytes: 65536, maxConnections: 4, maxConcurrentRequests: 2, maxConcurrentExecutions: 1, headerTimeoutMs: 1000,
    shutdownGraceMs: 1000, admissionWaitMs: 10, busyRetryLimit } }));
  return { project, env: { HOME: join(project, 'h'), USERPROFILE: join(project, 'h') } };
}
const observer = { async onPage() {}, async onError() {} };

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] a BUSY answer is retried a bounded number of times and then succeeds', async () => {
  const f = await fixture(2), service = await startConfiguredRuntimeService(f.project, observer, { env: f.env });
  try {
    mocked.busy = 2; mocked.calls = 0;
    await expect(createConfiguredRuntimeClient(f.project, { env: f.env }).describeService()).resolves.toMatchObject({ schemaVersion: 1 });
    expect(mocked.calls).toBe(3);
    const client = createConfiguredRuntimeClient(f.project, { env: f.env });
    for (const [skew, descriptor, versions] of [
      [34, { schemaVersion: 1, limits: expect.any(Object), startedAt: expect.any(Number) }, [35, 34, 35, 35]],
      [33, { schemaVersion: 1, limits: expect.any(Object), startedAt: expect.any(Number) }, [35, 33, 35, 35]],
      [32, { schemaVersion: 1, limits: null, startedAt: null }, [35, 32, 35, 31, 35, 31]]] as const) {
      mocked.skew = skew; mocked.versions = [];
      const described = await client.describeService();
      expect({ schemaVersion: described.schemaVersion, limits: described.limits ?? null, startedAt: described.startedAt ?? null }).toEqual(descriptor);
      // Only the service's own answer is a refusal; a v32 one gives none, so the outcome is unknown and the version is added information.
      const older = { code: skew === 32 ? 'LOCAL_RUNTIME_TRANSPORT' : 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { service: skew, client: 35 } };
      const refused = await client.inspectRun({ schemaVersion: 1, scopeId: 's', runId: 'r' }).catch((error: unknown) => error as DeckentError);
      expect(refused).toMatchObject(older);
      for (const locale of ['en', 'tr'] as const) expect((refused as DeckentError).localize!(locale).message).toContain('deckent runtime restart');
      // A new client never writes through an older service: its request is sent once, in its own version only; the rest is the read-only look at who answers.
      await expect(client.setSecret({ schemaVersion: 1, scopeId: 's', name: 'PROVIDER_TOKEN', value: 'v' })).rejects.toMatchObject(older);
      expect(mocked.versions).toEqual(versions);
      // `secret set --main` and /provider look first: the versions reach the person's text through the preparation's own result.
      const custody = await prepareProviderSecret(f.project, 's', { env: f.env }, { attest: async () => true });
      expect(custody).toMatchObject({ state: 'refused', code: older.code, client: 35, service: skew });
      // A surface that needs this protocol (the terminal's opening) gets the same answer and starts no second service.
      const launch = vi.fn(); mocked.versions = [];
      await expect(ensureConfiguredRuntimeService(f.project, { env: f.env }, launch, undefined, undefined, true, 'named')).rejects.toMatchObject(older);
      expect(launch).not.toHaveBeenCalled(); expect(mocked.versions).toEqual(skew === 32 ? [35, 35, 31] : [35]);
    }
    mocked.skew = 0;
  } finally { await service.stop(); await service.done; }
}, 10000);

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] the question before a delivery card and the card itself wait out a BUSY answer; a persistent one names itself as the cause', async () => {
  const f = await fixture(2), logged: { code: string; detail: string }[] = [], service = await startConfiguredRuntimeService(f.project, { ...observer, onQueryFailure(event) { logged.push(event); } }, { env: f.env });
  try {
    const queue = configuredTargetQueueTerminal(f.project, { env: f.env }, { attest: async () => true }), part = { scopeId: 's', runId: 'r', taskId: 't' };
    const caused = (error: unknown) => (error as DeckentError).cause as DeckentError | undefined;
    mocked.busy = 2; mocked.sent = [];
    expect(caused(await queue.askDelivery(part, 'person').catch((error: unknown) => error))?.code).not.toBe('RUNTIME_SERVICE_BUSY');
    expect(mocked.sent).toEqual(['challengeTargetQueue', 'challengeTargetQueue', 'challengeTargetQueue']);
    mocked.busy = 2; mocked.sent = [];
    expect(await queue.confirmDeliveryQueue({ schemaVersion: 1, scopeId: 's', commandId: 'c' }, async () => 'no').catch((error: unknown) => error)).not.toMatchObject({ code: 'RUNTIME_SERVICE_BUSY' });
    expect(mocked.sent.slice(0, 3)).toEqual(['inspectTargetQueue', 'inspectTargetQueue', 'inspectTargetQueue']);
    // The service log names why a question was not recorded: codes only.
    expect(logged[0]).toMatchObject({ code: 'POLICY_UNAVAILABLE', detail: 'POLICY_UNAVAILABLE' });
    mocked.busy = 100;
    const lost = await queue.askDelivery(part, 'person').catch((error: unknown) => error);
    expect(lost).toMatchObject({ code: 'QUEUE_ASK_NOT_RECORDED' }); expect(caused(lost)?.code).toBe('RUNTIME_SERVICE_BUSY');
  } finally { await service.stop(); await service.done; }
}, 10000);

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] a persistent BUSY stops after the configured retries with the typed BUSY and its retryAfterMs; limit 0 never retries', async () => {
  const f = await fixture(2), service = await startConfiguredRuntimeService(f.project, observer, { env: f.env });
  try {
    mocked.busy = 100; mocked.calls = 0;
    await expect(createConfiguredRuntimeClient(f.project, { env: f.env }).describeService()).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_BUSY', params: { retryAfterMs: 5 } });
    expect(mocked.calls).toBe(3);
  } finally { await service.stop(); await service.done; }
  clearConfigCache();
  const none = await fixture(0), second = await startConfiguredRuntimeService(none.project, observer, { env: none.env });
  try {
    mocked.busy = 100; mocked.calls = 0;
    await expect(createConfiguredRuntimeClient(none.project, { env: none.env }).describeService()).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_BUSY' });
    expect(mocked.calls).toBe(1);
  } finally { await second.stop(); await second.done; }
}, 10000);

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] what a service may do unasked is sent only to this program\'s own build, asked right before each send; everything else goes through', async () => {
  const f = await fixture(1), options = { env: f.env }, own = 'a'.repeat(64), ticket = { schemaVersion: 1, scopeId: 's', commandId: 'c' } as const;
  const client = createConfiguredRuntimeClient(f.project, options), permit = configuredTargetQueueTerminal(f.project, options, { attest: async () => true }).permitDeliveryQueue;
  const requests = { proposeRun: () => client.proposeRun(proposalFixture()), executeTargetQueue: () => permit(ticket) }, mismatch = { code: 'RUNTIME_SERVICE_BUILD_MISMATCH' };
  const start = (build: string | null | undefined) => { mocked.build = build; return startConfiguredRuntimeService(f.project, observer, options); };
  let service = await start('b'.repeat(64));
  try {
    for (const [running, asking] of [['b'.repeat(64), own], [null, own], [own, null], [null, undefined], [own, undefined]] as const) {
      await service.stop(); await service.done; service = await start(running); mocked.build = asking;
      expect.soft(await inspectRuntimeServiceBuild(f.project, options)).toBe(running && asking !== null ? 'other' : 'unknown');
      for (const request of Object.values(requests)) { mocked.sent = []; await expect(request()).rejects.toMatchObject(mismatch); expect(mocked.sent).toEqual(['describeService']); }
      mocked.sent = []; const refused = await client.decideApproval({ schemaVersion: 1, scopeId: 's', approvalId: 'a', commandId: 'yes', expectedRevision: 0, decision: 'allow', reason: 'go' }).catch((error: unknown) => error); expect(refused).not.toMatchObject(mismatch); await client.inspectRun({ schemaVersion: 1, scopeId: 's', runId: 'r' }).catch(() => undefined); expect(mocked.sent).toEqual(['decideApproval', 'inspectRun']);
    }
    // `undefined`: both run from this TypeScript source, and each names it itself.
    for (const same of [own, undefined]) {
      await service.stop(); await service.done; service = await start(same); expect(await inspectRuntimeServiceBuild(f.project, options)).toBe('same');
      for (const [operation, request] of Object.entries(requests)) { mocked.sent = []; expect(await request().catch((error: unknown) => error)).not.toMatchObject(mismatch); expect(mocked.sent).toEqual(['describeService', operation]); }
    }
    // The service was exchanged after an earlier request went through: nothing is remembered.
    await service.stop(); await service.done; service = await start('b'.repeat(64)); mocked.build = own; await expect(requests.proposeRun()).rejects.toMatchObject(mismatch);
  } finally { await service.stop(); await service.done; }
}, 20000);
