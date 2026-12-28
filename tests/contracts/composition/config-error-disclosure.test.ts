import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { errorCauseCodes, queryFailure } from '#composition/core/query-errors/index.js';
import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { deliveryAskClient, RUNTIME_SERVICE_SCHEMA_VERSION, runtimeServiceErrorParams, WORK_PERMIT_HOLD_REASONS } from '#engine/index.js';
import { clearConfigCache, ConfigValidationError, ErrorRegistry, loadConfig, resolveGlobalConfigPaths } from '#platform/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';

// PR #327 P1: a refused configuration names its file to the person at the terminal; what leaves that terminal carries setting names and defined reasons only.
const PRIVATE = /ayse|acme|gizli|\/home\/|\/tmp\//iu;
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function installation() {
  const base = await mkdtemp(join(tmpdir(), 'dk-config-disclosure-')); roots.push(base);
  const home = join(base, 'home/ayse.yilmaz'), project = join(home, 'acme-musteri'), options = { env: { HOME: home } };
  const global = resolveGlobalConfigPaths(options.env).platformPath;
  await mkdir(join(project, '.deckent'), { recursive: true }); await mkdir(dirname(global), { recursive: true });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: join(project, 'data') }, cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
    cancellationRuntime: { scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 1000 } }));
  await writeFile(global, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: 'svc' } } }));
  // A wrong value, a value that is itself private and a key name the person made up.
  const breakGlobal = async () => { await writeFile(global, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: 'svc' } }, max_workers: 'gizli-deger', output_mode: 'gizli-kip', acme_gizli_alan: 1 })); clearConfigCache(); };
  return { project, options, global, breakGlobal };
}
const refused = async (f: Awaited<ReturnType<typeof installation>>) => {
  await f.breakGlobal();
  const error = await loadConfig(f.project, f.options).then(() => undefined, (failure: unknown) => failure);
  if (!(error instanceof ConfigValidationError)) throw new Error('expected a refused configuration');
  return error;
};

it.skipIf(process.platform === 'win32')('the runtime serve --json record and the MCP answer name the setting and the reason, never the file, the value or an unknown key; the terminal still names the file', async () => {
  const f = await installation(), error = await refused(f), lines: string[] = [];
  expect(ErrorRegistry.describe(error, 'tr')!.message).toContain(f.global);
  const controller = new AbortController(); controller.abort();
  expect(await main(['runtime', 'serve', '--json'], { root: '/fixture/project', env: { HOME: '/fixture/home' }, signal: controller.signal, stdout: { write() {} }, stderr: { write(text: string) { lines.push(text); } },
    async startRuntimeService(_root, observer) { await observer.onRunProgressionError?.({ scopeId: 's', runId: 'r' }, queryFailure(error));
      return { endpoint: 'e', layout: {} as never, done: Promise.resolve(), async stop() { return { state: 'clean', remainingRequests: 0, recoveryPending: false }; } } as never; } })).toBe(0);
  const record = lines.find(line => line.includes('run-progression-failed'))!;
  expect(JSON.parse(record)).toMatchObject({ code: 'CONFIG_VALIDATION', params: { issues: expect.stringContaining('max_workers') } });
  expect(record).not.toMatch(PRIVATE);

  const server = createMcpServer({ async inspectRun() { throw queryFailure(error); }, async inspectInventory() { return {}; } }, { maxConcurrentCalls: 1, responseMaxBytes: 8192 }, 'tr');
  const [ct, st] = InMemoryTransport.createLinkedPair(); await server.connect(st);
  const client = new Client({ name: 'worker', version: '1' }); await client.connect(ct);
  try {
    const answer = JSON.stringify(await client.callTool({ name: 'inspect_run', arguments: { schemaVersion: 1, scopeId: 's', runId: 'r' } }));
    expect(answer).toContain('CONFIG_VALIDATION'); expect(answer).toContain('max_workers'); expect(answer).not.toMatch(PRIVATE); expect(answer).not.toMatch(/\{issues\}/u);
  } finally { await client.close(); await server.close(); }
});

it.skipIf(process.platform !== 'linux')('the running service answers a request over a configuration broken after its start without the file, the value or an unknown key', async () => {
  const f = await installation(); let handler!: adapters.RuntimeServiceHandler;
  vi.spyOn(adapters, 'acquireLocalRuntimeSocketGuard').mockResolvedValue({ custodyId: 'a'.repeat(64), async release() {},
    async start(serve) { handler = serve; return { endpoint: 'controlled-config-socket', termination: new Promise(() => {}), stopAccepting() {}, disconnectClients() {}, async dispose() {} }; } });
  (await openConfiguredAttemptStore(f.project, f.options)).store.close();
  const service = await startConfiguredRuntimeService(f.project, { onPage() {}, onError() {} }, f.options);
  try {
    await f.breakGlobal();
    const response = await handler({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'config', operation: 'inspectInventory', input: { schemaVersion: 1, scopeId: 's' } },
      { pid: process.pid, uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, assurance: 'linux-so-peercred' });
    expect(response).toMatchObject({ ok: false, error: { code: 'CONFIG_VALIDATION', params: { issues: expect.stringContaining('max_workers') } } });
    expect(JSON.stringify(response)).not.toMatch(PRIVATE);
  } finally { await service.stop(); await service.done; }
});

it('portable parameters keep declared names only, and a secret at the length limit is redacted before the text is cut', () => {
  const issues = (path: string, reason = 'invalid_type') => new ConfigValidationError([{ path, reason }], 'en').params!['issues'];
  expect(issues('execution.docker.pids')).toBe('execution.docker.pids: invalid value (incorrect value type)');
  for (const [path, reason] of [['/home/ayse/acme/config.json', 'OBJECT_REQUIRED'], ['execution.acme-gizli', 'unrecognized_keys'], ['execution.docker.pids.acme', 'invalid_type'], ['max_workers', 'received acme-gizli']] as const)
    expect(issues(path, reason)).not.toMatch(PRIVATE);
  expect(issues('execution.adoption.verification.criteria.0.parameters.acme')).toBe('execution.adoption.verification.criteria.*.parameters.*: invalid value (incorrect value type)');
  expect(issues('execution.adoption.verification.criteria.123456')).not.toContain('123456'); // an unknown key written with dots may end in a number
  const secret = `sk-ant-api03-${'A1b2C3d4'.repeat(6)}`;
  expect(runtimeServiceErrorParams({ detail: `${'x '.repeat(248)}${secret}` })!['detail']).not.toContain('sk-ant');
});

it('the work permit\'s failures carry defined reasons only: no place the person listed, no file and no cause', async () => {
  const field = new ConfigValidationError([{ path: 'execution.adoption.workPermit.alwaysAskPaths.0', reason: 'invalid_string' }, { path: 'execution.adoption.workPermit./home/ayse/acme', reason: 'unrecognized_keys' }], 'en').params!['issues'];
  expect(field).toContain('execution.adoption.workPermit.alwaysAskPaths.*'); expect(field).not.toMatch(PRIVATE);
  for (const reason of WORK_PERMIT_HOLD_REASONS) { const error = ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason } }); expect(runtimeServiceErrorParams(error.params)).toEqual({ reason }); expect(ErrorRegistry.describe(error, 'en')!.message).not.toMatch(/\{\w+\}/u); }
  const ask = deliveryAskClient({ carriesPermit: async () => true, interactive: async () => {}, direct: async () => null, call: async () => { throw new Error('/home/ayse/acme/ledger.sqlite is full'); } });
  const lost = await ask({ scopeId: 's', runId: 'r', taskId: 't' }, 'person').then(() => undefined, (error: unknown) => error) as InstanceType<typeof ConfigValidationError>;
  expect(lost).toMatchObject({ code: 'QUEUE_ASK_NOT_RECORDED' }); expect(runtimeServiceErrorParams(lost.params)).toBeUndefined(); expect(ErrorRegistry.describe(lost, 'tr')!.message).not.toMatch(PRIVATE);
  expect(errorCauseCodes(lost)).toBe('QUEUE_ASK_NOT_RECORDED < Error'); // what the log and a failed journey may name
});
