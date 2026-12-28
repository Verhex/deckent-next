import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { modelActivationTargetId, modelCatalogTargetId, type ModelActivationInspection, type ModelActivationResult,
  type ModelBindingInspection } from '#engine/index.js';
import { openSqliteModelActivationStore } from '#adapters/index.js';
import { clearConfigCache, prepareProductFile, resolveProductLayout } from '#platform/index.js';
import { orderedSteps } from '../support/ordered-steps.js';
import { runInTerminal, lastJson } from '../support/terminal-cli.js';
import { mcpPrincipalRef } from '#domain/index.js';

const execute = promisify(execFile), roots: string[] = [];
const sdk = resolve('dist/index.js'), cli = resolve('dist/composition/core/cli/internal/entry.js'), mcp = resolve('dist/composition/core/mcp/internal/entry.js');
const sqlite = { busyTimeoutMs: 1_000, journalMode: 'delete' as const, durability: 'full' as const };
afterAll(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function bounded<T>(promise: Promise<T>, label: string, milliseconds = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), milliseconds); })]); }
  finally { if (timer) clearTimeout(timer); }
}
const sdkProgram = `
import { pathToFileURL } from 'node:url';
const [entry, operation, project, encoded] = process.argv.slice(1), api = await import(pathToFileURL(entry).href), input = JSON.parse(encoded);
try {
  const value = operation === 'binding' ? await api.inspectModelBinding(project, input, { env: process.env })
    : operation === 'inspect' ? await api.inspectModelActivation(project, input, { env: process.env })
    : operation === 'register' ? await api.applyModelCatalog(project, input, { env: process.env })
    : await api.admitModelActivation(project, input, { env: process.env });
  console.log(JSON.stringify({ ok: true, value }));
} catch (error) { console.log(JSON.stringify({ ok: false, code: error?.code ?? 'UNKNOWN' })); }
`;
async function callSdk<T>(project: string, env: Record<string, string>, operation: 'binding' | 'inspect' | 'admit' | 'register', input: unknown, terminal = false) {
  const argv = ['--input-type=module', '-e', sdkProgram, sdk, operation, project, JSON.stringify(input)];
  const output = terminal ? (await runInTerminal([process.execPath, ...argv], project, env)).output
    : (await execute(process.execPath, argv, { cwd: project, env, timeout: 10_000, maxBuffer: 1_048_576 })).stdout;
  return lastJson(output) as { ok: true; value: T } | { ok: false; code: string };
}
async function callMcp(project: string, env: Record<string, string>, name: string, args: Record<string, unknown>, expectedError?: string) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [mcp, '--project', project], env, stderr: 'pipe' });
  const diagnostics: Buffer[] = []; transport.stderr?.on('data', chunk => diagnostics.push(Buffer.from(chunk)));
  const client = new Client({ name: 'model-activation-process', version: '1' });
  try {
    await bounded(client.connect(transport), 'MCP_CONNECT_TIMEOUT');
    const tool = (await bounded(client.listTools(), 'MCP_LIST_TIMEOUT')).tools.find(value => value.name === name);
    expect(tool?.annotations).toMatchObject(name === 'inspect_model_activation'
      ? { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
      : { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    const result = await bounded(client.callTool({ name, arguments: args }),
      `MCP_CALL_TIMEOUT:${Buffer.concat(diagnostics).toString('utf8').slice(-2048)}`);
    if (expectedError) {
      expect(result.isError).toBe(true);
      expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ schemaVersion: 1, code: expectedError , message: expect.any(String) });
    } else expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent;
  } finally {
    const failures: unknown[] = [];
    try { await bounded(client.close(), `MCP_CLIENT_CLOSE_TIMEOUT:${Buffer.concat(diagnostics).toString('utf8').slice(-2048)}`); }
    catch (error) { failures.push(error); }
    try { await bounded(transport.close(), 'MCP_TRANSPORT_CLOSE_TIMEOUT'); }
    catch (error) { failures.push(error); }
    expect(transport.pid).toBeNull(); expect(failures, 'MCP_CLOSE_FAILED').toEqual([]);
  }
}

describe.skipIf(process.platform === 'win32')('requires POSIX managed storage; MANAGED_FILE_UNSUPPORTED — shares exact activation state across SDK, compiled CLI and stdio MCP without catalog resurrection', () => {
  // One activation ledger flows through the steps in order; each step spawns its own SDK, CLI and MCP children under the default test bound.
  const step = orderedSteps('activation ledger');
  const env: Record<string, string> = {}, reference = { providerId: 'provider', providerVersion: 1, modelId: 'model', modelVersion: 1 };
  const catalog = { schemaVersion: 1 as const, revision: 'catalog-1', providers: [{ id: 'provider', version: 1,
    models: [{ id: 'model', version: 1, nativeId: 'vendor/native:model', protocols: [{ family: 'responses', version: '1', capabilities: [] }] }] }] };
  const target = modelActivationTargetId(reference), principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  const catalogTargets = [null, 'vendor/native:model'].map(modelId => modelCatalogTargetId({ channelId: reference.providerId, modelId }));
  const grant = { id: 'model-owner', effect: 'allow', actions: ['activate', 'deactivate', 'inspect'], scopes: ['scope-a'], principals,
    resource: { kind: 'model-activation', ids: [target, ...catalogTargets] } };
  const flags = ['--scope', 'scope-a', '--provider', 'provider', '--provider-version', '1', '--model', 'model', '--model-version', '1', '--json'];
  let project: string, data: string, configPath: string, config: Record<string, unknown>, ledger: string, policyPath: string;
  let observed: Extract<ModelBindingInspection, { status: 'declared' }>, activated: ModelActivationResult;
  let activate: Record<string, unknown>;

  beforeAll(async () => {
    await Promise.all([sdk, cli, mcp].map(path => access(path).catch(() => { throw new Error('BUILD_REQUIRED'); })));
    const root = await mkdtemp(join(tmpdir(), 'deckent-model-activation-surface-')); roots.push(root);
    project = join(root, 'project'); data = join(root, 'data'); const home = join(root, 'home');
    await Promise.all([mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(home, { mode: 0o700 }), mkdir(data, { mode: 0o700 })]);
    Object.assign(env, { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' });
    configPath = join(project, '.deckent/config.json'); config = { layout: { root: data }, storage: { driver: 'sqlite', sqlite }, provider_catalog: catalog };
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
    ledger = await prepareProductFile(resolveProductLayout({ projectRoot: project, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
    const seed = await openSqliteModelActivationStore(ledger, sqlite); seed.close();
    policyPath = join(data, 'policy.json');
    await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'policy-1', restrictions: [], grants: [grant,
      { ...grant, id: 'catalog-registration', scopes: 'all', actions: ['activate'], resource: { kind: 'model-activation', ids: [catalogTargets[0]] } }] }), { mode: 0o600 });
  });

  step('requires a real unmarked PTY and current policy before any configured activation write', async () => {
    const binding = await callSdk<ModelBindingInspection>(project, env, 'binding', reference);
    if (!binding.ok || binding.value.status !== 'declared') throw new Error('FIXTURE_BINDING_MISSING');
    const input = { schemaVersion: 1, action: 'activate', commandId: 'refused', scopeId: 'scope-a', reference,
      expectedRevision: 0, catalogRevision: catalog.revision, expectedBinding: binding.value.binding };
    const before = await readFile(ledger);
    expect(await callSdk(project, env, 'admit', input)).toEqual({ ok: false, code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await callSdk(project, { ...env, CI: 'true' }, 'admit', input, true)).toEqual({ ok: false, code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await callSdk(project, env, 'admit', { ...input, witness: true })).toEqual({ ok: false, code: 'MODEL_ACTIVATION_INVALID' });
    const cliRefusal = await runInTerminal([process.execPath, cli, 'models', 'activate', ...flags.slice(0, -1), '--command-id', input.commandId,
      '--expected-revision', '0', '--binding-digest', binding.value.binding.digest, '--catalog-revision', catalog.revision, '--json'], project, { ...env, CI: 'true' });
    expect(cliRefusal.code).toBe(1);
    expect(cliRefusal.output).toContain('AUTHORITY_WITNESS_REQUIRED');
    const policy = await readFile(policyPath);
    await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'denied', restrictions: [], grants: [{ ...grant, actions: ['inspect'] }] }));
    try {
      expect(await callSdk(project, env, 'admit', input, true)).toEqual({ ok: false, code: 'POLICY_DENIED' });
      expect(await readFile(ledger)).toEqual(before);
    } finally { await writeFile(policyPath, policy); }
  });

  // Nine processes in one case took 17.6 to 29.8 s on hosted runners, so the activation, its replays and the inspection are three steps.
  step('SDK activates the declared binding once', async () => {
    const observedResult = await callSdk<ModelBindingInspection>(project, env, 'binding', reference); expect(observedResult.ok).toBe(true);
    const binding = (observedResult as { ok: true; value: ModelBindingInspection }).value;
    if (binding.status !== 'declared') throw new Error('FIXTURE_BINDING_MISSING');
    observed = binding;
    activate = { schemaVersion: 1 as const, action: 'activate' as const, commandId: 'activate-a', scopeId: 'scope-a', reference,
      expectedRevision: 0, catalogRevision: catalog.revision, expectedBinding: observed.binding };
    const provider = catalog.providers[0]!;
    const registration = await callSdk(project, env, 'register', { schemaVersion: 1, commandId: 'catalog-seed', scopeId: 'scope-a', action: 'register',
      catalog: { schemaVersion: 2, revision: catalog.revision, providers: [{ ...provider,
        channel: { kind: 'http-api', cli: null, aliases: [] }, models: provider.models.map(model => ({ ...model,
          lifecycle: { state: 'active', deprecatedOn: null, retireNotBefore: null, retiredOn: null, source: null }, minCliVersion: null, efforts: [], aliases: [] })) }] } });
    expect(registration.ok).toBe(true);
    const activationResult = await callSdk<ModelActivationResult>(project, env, 'admit', activate, true); expect(activationResult.ok).toBe(true);
    activated = (activationResult as { ok: true; value: ModelActivationResult }).value;
    expect(activated).toMatchObject({ replayed: false, receipt: { record: { state: 'active', revision: 1 } } });

    const db = new DatabaseSync(ledger, { readOnly: true });
    try {
      expect(db.prepare('SELECT channel_id,model_id,revision,state FROM model_catalog_activations ORDER BY model_id').all()).toEqual([
        { channel_id: 'provider', model_id: '', revision: 1, state: 'active' },
        { channel_id: 'provider', model_id: 'vendor/native:model', revision: 1, state: 'active' },
      ]);
    } finally { db.close(); }
  });

  step('an SDK replay needs a person only where it writes: an active binding stays, a missing worker child is repaired', async () => {
    const written = await readFile(ledger);
    expect(await callSdk(project, env, 'admit', activate)).toEqual({ ok: true, value: { ...activated, replayed: true } });
    expect(await callSdk(project, env, 'admit', { ...activate, commandId: 'new-receipt-for-active-binding', expectedRevision: 1 }))
      .toEqual({ ok: false, code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(ledger)).toEqual(written);

    // A retained chat-only response from before the worker child committed is a new effect on replay.
    const partial = new DatabaseSync(ledger);
    try {
      const childId = `model-state-${createHash('sha256').update(String(activate['commandId'])).digest('hex')}-1`;
      partial.prepare('DELETE FROM model_catalog_receipts WHERE scope_id=? AND command_id=?').run('scope-a', childId);
      partial.prepare('DELETE FROM model_catalog_activations WHERE scope_id=? AND channel_id=? AND model_id=?')
        .run('scope-a', 'provider', 'vendor/native:model');
    } finally { partial.close(); }
    const partialBytes = await readFile(ledger);
    expect(await callSdk(project, env, 'admit', activate)).toEqual({ ok: false, code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await readFile(ledger)).toEqual(partialBytes);
    expect(await callSdk(project, env, 'admit', activate, true)).toEqual({ ok: true, value: { ...activated, replayed: true } });
    const repaired = new DatabaseSync(ledger, { readOnly: true });
    try {
      expect(repaired.prepare('SELECT revision,state FROM model_catalog_activations WHERE model_id=?').get('vendor/native:model'))
        .toEqual({ revision: 1, state: 'active' });
    } finally { repaired.close(); }
  });

  step('the compiled CLI inspection equals the SDK inspection', async () => {
    const cliInspection = JSON.parse((await execute(process.execPath, [cli, 'models', 'activation', ...flags],
      { cwd: project, env, timeout: 10_000, maxBuffer: 1_048_576 })).stdout);
    const inspected = await callSdk<ModelActivationInspection>(project, env, 'inspect', { schemaVersion: 1, scopeId: 'scope-a', reference });
    expect(inspected.ok).toBe(true); expect(cliInspection).toEqual((inspected as { ok: true; value: ModelActivationInspection }).value);
    expect(cliInspection.activation).toEqual(activated.receipt.record);
  });

  step('stdio MCP deactivates only under its own grant and an SDK replay does not resurrect the removed catalog', async () => {
    await writeFile(configPath, JSON.stringify({ layout: { root: data }, storage: { driver: 'sqlite', sqlite } }), { mode: 0o600 }); clearConfigCache();
    const deactivate = { schemaVersion: 1, action: 'deactivate', commandId: 'deactivate-a', scopeId: 'scope-a', reference,
      expectedRevision: 1, expectedBinding: observed.binding };
    // Owner authority is not MCP authority: the same command must fail without a named /mcp rule, with no ledger mutation.
    const beforeMcpGrant = createHash('sha256').update(await readFile(ledger)).digest('hex');
    await callMcp(project, env, 'admit_model_activation', deactivate, 'POLICY_DENIED');
    expect(createHash('sha256').update(await readFile(ledger)).digest('hex')).toBe(beforeMcpGrant);
    const mcpGrant = { ...grant, id: 'model-mcp', principals: principals.map(mcpPrincipalRef) };
    await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'policy-mcp', restrictions: [], grants: [grant, mcpGrant] }), { mode: 0o600 });
    const mcpResult = await callMcp(project, env, 'admit_model_activation', deactivate);
    expect(mcpResult).toMatchObject({ replayed: false, receipt: { record: { state: 'inactive', revision: 2 } } });
    const inactiveResult = await callSdk<ModelActivationInspection>(project, env, 'inspect', { schemaVersion: 1, scopeId: 'scope-a', reference });
    expect(inactiveResult.ok).toBe(true); const inactive = (inactiveResult as { ok: true; value: ModelActivationInspection }).value;
    expect(inactive.activation).toEqual((mcpResult as { receipt: { record: unknown } }).receipt.record);
    expect(await callSdk(project, env, 'admit', activate)).toEqual({ ok: true, value: { replayed: true, receipt: activated.receipt } });
    const stillInactive = await callSdk(project, env, 'inspect', { schemaVersion: 1, scopeId: 'scope-a', reference });
    expect(stillInactive.ok && stillInactive.value.activation).toEqual(inactive.activation);
  });

  step('compiled CLI reactivates and the stdio MCP inspection equals the SDK inspection', async () => {
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600 }); clearConfigCache();
    const activateFlags = ['models', 'activate', ...flags.slice(0, -1), '--command-id', 'activate-b', '--expected-revision', '2',
      '--binding-digest', observed.binding.digest, '--catalog-revision', catalog.revision, '--json'];
    const terminal = await runInTerminal([process.execPath, cli, ...activateFlags], project, env);
    expect(terminal.code).toBe(0);
    const cliActivated = lastJson(terminal.output);
    expect(cliActivated).toMatchObject({ replayed: false, receipt: { record: { state: 'active', revision: 3 } } });
    const mcpInspection = await callMcp(project, env, 'inspect_model_activation', { schemaVersion: 1, scopeId: 'scope-a', reference });
    const sdkInspection = await callSdk<ModelActivationInspection>(project, env, 'inspect', { schemaVersion: 1, scopeId: 'scope-a', reference });
    expect(sdkInspection.ok).toBe(true); expect(mcpInspection).toEqual((sdkInspection as { ok: true; value: ModelActivationInspection }).value);
  });

  step('compiled CLI renders the state in English and Turkish, refuses bad arguments and scope, and an empty policy denies without mutation', async () => {
    const humanEn = (await execute(process.execPath, [cli, 'models', 'activation', ...flags.slice(0, -1), '--lang', 'en'],
      { cwd: project, env, timeout: 10_000 })).stdout;
    const humanTr = (await execute(process.execPath, [cli, 'models', 'activation', ...flags.slice(0, -1), '--lang', 'tr'],
      { cwd: project, env, timeout: 10_000 })).stdout;
    // U2-S4: the state reads On/Off and the notice names what writes activation records (read-only views never reconcile them).
    expect(humanEn).toContain('saved activation state: On'); expect(humanEn).toContain('read-only views never reconcile them');
    expect(humanTr).toContain('kayıtlı etkinlik durumu: Açık'); expect(humanTr).toContain('salt okunur görünümler bunları eşitlemez');
    await expect(execute(process.execPath, [cli, 'models', 'activation', '--scope', 'scope-a', '--provider', 'provider'],
      { cwd: project, env, timeout: 10_000 })).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('CLI_ARGUMENT_MISSING') });
    await expect(execute(process.execPath, [cli, 'models', 'activation', ...flags.slice(0, -1).map(value => value === 'scope-a' ? 'wrong-scope' : value)],
      { cwd: project, env, timeout: 10_000 })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('POLICY_DENIED') });

    await writeFile(policyPath, JSON.stringify({ schemaVersion: 1, revision: 'policy-2', restrictions: [], grants: [] }), { mode: 0o600 });
    const beforeDeny = createHash('sha256').update(await readFile(ledger)).digest('hex');
    expect(await callSdk(project, env, 'admit', activate)).toEqual({ ok: false, code: 'POLICY_DENIED' });
    expect(createHash('sha256').update(await readFile(ledger)).digest('hex')).toBe(beforeDeny);
  });
});
