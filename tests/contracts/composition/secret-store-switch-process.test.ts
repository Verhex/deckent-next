import { spawn, type ChildProcess } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { clearConfigCache, resolveGlobalConfigPaths } from '#platform/index.js';
import { adoptInstalledEnvelope } from '../support/installed-envelope.js';
import { legacyEnvelope } from '../support/sealed-codec.js';
import { registerProviderConfig } from '#adapters/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { personEnv } from '../support/person-env.js';
import { cliChildEnv } from '../support/child-env.js';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { lastJson, runInTerminal } from '../support/terminal-cli.js';
import { createTerminalRuntimeClient } from '../support/terminal-runtime-client.js';

// SECRET-STORE-SWITCH on the shipped processes (owner 2026-10-08, option B): compiled `runtime serve` + compiled `deckent secret store`. A key in
// the plaintext file store is moved into the encrypted store, read back, the selection published and the plaintext copy removed; the switch is
// decided by the template v6 `first-run-secret-switch` grant and audited as `secret-store-switch`. A synthetic canary is searched afterwards.
// SEC-1 (owner A48-D5): every secret change and switch needs the service-held terminal witness, so they run on a real PTY (`runInTerminal`);
// the same commands from a pipe are refused by the service with AUTHORITY_WITNESS_REQUIRED and change nothing.
type Child = ChildProcess & { stdout: NonNullable<ChildProcess['stdout']>; stderr: NonNullable<ChildProcess['stderr']>; stdin: NonNullable<ChildProcess['stdin']> };
const CANARY = 'synthetic-canary-7e1a20-not-a-real-key', SEALED = 'core.secret-store.encrypted-file@1', FILE = 'core.secret-store.file@1';
const cli = resolve('dist/composition/core/cli/internal/entry.js');
const children = new Set<Child>(), cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.all([...children].map(child => child.exitCode !== null ? undefined : new Promise(done => child.once('close', done))));
  children.clear(); clearConfigCache();
  for (const close of cleanup.splice(0).reverse()) await close();
});
function ready(child: Child): Promise<void> {
  return new Promise((resolveReady, reject) => {
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += String(chunk);
      for (const line of buffer.split('\n')) { try { if ((JSON.parse(line) as { event?: string }).event === 'ready') resolveReady(); } catch { /* partial line */ } }
    });
    child.once('close', code => reject(new Error(`SERVICE_CLOSED_${code}`)));
  });
}
const terminal = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, answers: Parameters<typeof runInTerminal>[3] = []) =>
  runInTerminal([process.execPath, cli, ...args], cwd, personEnv(env), answers); // C-ADMIN: a person's terminal (no agent/CI markers)
function run(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject); child.once('close', code => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

it.skipIf(process.platform !== 'linux')('compiled CLI + service: file → encrypted moves the key, removes the plain text, selects the sealed store live; a downgrade needs confirmation', async () => {
  registerProviderConfig();
  const root = await mkdtemp(join(tmpdir(), 'deckent-store-switch-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'), home = join(root, 'home');
  await mkdir(project, { recursive: true }); await mkdir(home, { mode: 0o700 });
  const env = cliChildEnv({ HOME: home, DECKENT_LANGUAGE: 'en', NO_COLOR: '1' }); delete env['DECKENT_HOME']; delete env['DECKENT_GLOBAL_HOME'];
  await applyPolicyTemplateInstallation(project, 'installation');
  await writeFile(join(project, '.deckent', 'config.json'), JSON.stringify({ terminal: { scopeId: 'installation' },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['installation'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { inputMaxBytes: 262144, responseMaxBytes: 65536, maxConnections: 8, maxConcurrentRequests: 4, maxConcurrentExecutions: 1,
      headerTimeoutMs: 1000, responseTimeoutMs: 5000, shutdownGraceMs: 1000 } }), { mode: 0o600 });
  const globalPath = resolveGlobalConfigPaths(env).platformPath, globalRoot = dirname(globalPath);
  await mkdir(globalRoot, { recursive: true, mode: 0o700 }); await chmod(globalRoot, 0o700);
  await adoptInstalledEnvelope(cli, project, env, globalPath);
  await writeFile(globalPath, JSON.stringify({ secrets: { store: FILE } }), { mode: 0o600 });
  const opened = await openConfiguredAttemptStore(project, { env }); const ledger = opened.path;
  opened.store.close(); clearConfigCache();
  const service = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
  children.add(service); let serviceOut = ''; service.stdout.on('data', chunk => { serviceOut += String(chunk); }); service.stderr.on('data', chunk => { serviceOut += String(chunk); });
  await ready(service);
  const printed: string[] = [];
  // SEC-1 × C-ADMIN layers: from a pipe the CLI refuses `secret set` before reading stdin (SECRET_SET_TERMINAL_REQUIRED); nothing stored.
  const piped = await run(['secret', 'set', 'PLANTED_TOKEN', '--scope', 'installation', '--json'], project, env, 'synthetic-planted-value\n'); printed.push(piped.stdout, piped.stderr);
  expect(piped.code).not.toBe(0); expect(piped.stdout + piped.stderr).toContain('SECRET_SET_TERMINAL_REQUIRED');
  const set = await terminal(['secret', 'set', 'PROVIDER_TOKEN', '--main', '--scope', 'installation', '--json'], project, env, [{ when: 'PROVIDER_TOKEN: ', send: `${CANARY}\r` }]); printed.push(set.output);
  expect(set.code, set.output).toBe(0);
  expect((await readFile(join(globalRoot, 'secrets.json'), 'utf8')).includes('PLANTED_TOKEN')).toBe(false);
  expect((await readFile(join(globalRoot, 'secrets.json'))).includes(Buffer.from(CANARY))).toBe(true);

  const listed = await run(['secret', 'store', '--list', '--json'], project, env); printed.push(listed.stdout, listed.stderr);
  expect(JSON.parse(listed.stdout)).toEqual({ schemaVersion: 1, current: FILE, stores: ['core.secret-store.env@1', FILE, SEALED] });
  const switched = await terminal(['secret', 'store', '--to', SEALED, '--scope', 'installation', '--json'], project, env); printed.push(switched.output);
  expect(switched.code, switched.output).toBe(0);
  expect(lastJson(switched.output)).toEqual({ schemaVersion: 1, scopeId: 'installation', status: 'switched', from: FILE, to: SEALED, entries: 1, downgrade: false, cleaned: true });
  // The plaintext copy is gone; the installation config selects the sealed store (other keys kept); the key opens with the installation key.
  expect(JSON.parse(await readFile(join(globalRoot, 'secrets.json'), 'utf8'))).toEqual({ schemaVersion: 1, secrets: {} });
  expect(JSON.parse(await readFile(globalPath, 'utf8'))).toMatchObject({ secrets: { store: SEALED } });
  expect(await legacyEnvelope(globalRoot).get('PROVIDER_TOKEN')).toBe(CANARY);
  // The running service uses the new selection without a restart: the next change lands in the sealed store.
  const next = await terminal(['secret', 'set', 'SECOND_TOKEN', '--main', '--scope', 'installation', '--json'], project, env, [{ when: 'SECOND_TOKEN: ', send: 'synthetic-second-value\r' }]); printed.push(next.output);
  expect(lastJson(next.output)).toMatchObject({ action: 'set', backend: SEALED });
  // The same switch again is current (nothing left to clean); a downgrade without confirmation moves nothing.
  const again = await terminal(['secret', 'store', '--to', SEALED, '--scope', 'installation', '--json'], project, env); printed.push(again.output);
  expect(lastJson(again.output)).toMatchObject({ status: 'current', cleaned: true });
  // A downgrade not confirmed at the terminal moves nothing (with --json no question is asked: the service answers); a confirmed one from a pipe
  // is refused by the service (the witness layer; the CLI does not refuse a store switch itself).
  const downgrade = await terminal(['secret', 'store', '--to', FILE, '--scope', 'installation', '--json'], project, env, [{ when: 'Continue?', send: 'n\r' }]); printed.push(downgrade.output);
  expect(downgrade.code).not.toBe(0);
  expect(downgrade.output).toContain('SECRET_STORE_DOWNGRADE_UNCONFIRMED');
  const pipedDowngrade = await run(['secret', 'store', '--to', FILE, '--confirm-downgrade', '--scope', 'installation', '--json'], project, env); printed.push(pipedDowngrade.stdout, pipedDowngrade.stderr);
  expect(pipedDowngrade.code).not.toBe(0); expect(pipedDowngrade.stdout + pipedDowngrade.stderr).toContain('AUTHORITY_WITNESS_REQUIRED');
  expect(JSON.parse(await readFile(globalPath, 'utf8'))).toMatchObject({ secrets: { store: SEALED } });

  const db = new DatabaseSync(ledger, { readOnly: true });
  let subjects: { kind: string }[];
  try { subjects = db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => (JSON.parse(String(row['record'])) as { event: { subject: { kind: string } } }).event.subject); }
  finally { db.close(); }
  expect(subjects.filter(subject => subject.kind === 'secret-store-switch')).toEqual([{ kind: 'secret-store-switch', from: FILE, to: SEALED, entries: 1, downgrade: false,
    decision: { effect: 'allow', ruleId: 'first-run-secret-switch' } }]);
  service.kill('SIGTERM'); await new Promise(done => service.once('close', done));
  expect(printed.join('\n') + serviceOut).not.toContain(CANARY);
  for (const entry of await readdir(globalRoot, { recursive: true })) {
    const bytes = await readFile(join(globalRoot, String(entry))).catch(() => null);
    expect(bytes?.includes(Buffer.from(CANARY)) ?? false, String(entry)).toBe(false);
  }
}, 120_000);

it.skipIf(process.platform !== 'linux')('compiled env guard and direct runtime client block missing refs; confirmed switch never copies env values', async () => {
  registerProviderConfig();
  const root = await mkdtemp(join(tmpdir(), 'deckent-env-switch-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'), home = join(root, 'home');
  await mkdir(project, { mode: 0o700 }); await mkdir(home, { mode: 0o700 });
  const env = cliChildEnv({ HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1', PROVIDER_TOKEN: CANARY });
  await applyPolicyTemplateInstallation(project, 'installation');
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ terminal: { scopeId: 'installation' },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['installation'], pollIntervalMs: 1000, failureBackoffMs: 1000 } }), { mode: 0o600 });
  await mkdir(env['DECKENT_GLOBAL_HOME']!, { recursive: true, mode: 0o700 });
  // SEC-3: only the installation (global) layer may hold a $DECK reference.
  const installationPath = resolveGlobalConfigPaths(env).platformPath; await mkdir(dirname(installationPath), { recursive: true, mode: 0o700 });
  await adoptInstalledEnvelope(cli, project, env, installationPath);
  await writeFile(installationPath, JSON.stringify({ projectName: '$DECK:PROVIDER_TOKEN' }), { mode: 0o600 });
  const opened = await openConfiguredAttemptStore(project, { env }); opened.store.close(); clearConfigCache();
  const service = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
  children.add(service); let printed = '';
  service.stdout.on('data', chunk => { printed += String(chunk); }); service.stderr.on('data', chunk => { printed += String(chunk); });
  await ready(service).catch(error => { throw new Error(`${(error as Error).message}: ${printed.split(CANARY).join('[canary]')}`); });
  const blocked = await run(['secret', 'store', '--to', SEALED, '--scope', 'installation', '--json'], project, env);
  expect(blocked.code).toBe(1); expect(blocked.stderr).toContain('PROVIDER_TOKEN'); printed += blocked.stdout + blocked.stderr;
  // The direct runtime client: without a terminal witness the service refuses before its own env guard; on a real PTY the guard answers.
  await expect(createConfiguredRuntimeClient(project, { env }).switchSecretStore({ schemaVersion: 1, scopeId: 'installation', to: SEALED, confirmDowngrade: false, confirmEnvMissing: true }))
    .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  const client = createTerminalRuntimeClient(project, { env });
  await expect(client.switchSecretStore({ schemaVersion: 1, scopeId: 'installation', to: SEALED, confirmDowngrade: false }))
    .rejects.toMatchObject({ code: 'SECRET_STORE_ENV_UNCONFIRMED' });
  const switched = await terminal(['secret', 'store', '--to', SEALED, '--confirm-env-missing', '--scope', 'installation', '--json'], project, env);
  expect(switched.code, switched.output).toBe(0); expect(lastJson(switched.output)).toMatchObject({ status: 'switched', entries: 0 });
  printed += switched.output;
  expect(await legacyEnvelope(env['DECKENT_GLOBAL_HOME']!).get('PROVIDER_TOKEN')).toBeUndefined();
  service.kill('SIGTERM'); await new Promise(done => service.once('close', done));
  expect(printed).not.toContain(CANARY);
  for (const base of [env['DECKENT_GLOBAL_HOME']!, join(project, '.deckent')]) {
    for (const entry of await readdir(base, { recursive: true })) {
      const bytes = await readFile(join(base, String(entry))).catch(() => null);
      expect(bytes?.includes(Buffer.from(CANARY)) ?? false, String(entry)).toBe(false);
    }
  }
}, 120_000);

it.skipIf(process.platform !== 'linux')('a service on another global folder refuses the store switch and the key the person chose for theirs; restarted on it, both land there', async () => {
  registerProviderConfig();
  const root = await mkdtemp(join(tmpdir(), 'deckent-other-global-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'), home = join(root, 'home'), folders = { a: join(root, 'global-a'), b: join(root, 'global-b') };
  for (const path of [project, home, folders.a, folders.b]) await mkdir(path, { mode: 0o700 });
  const made = (folder: string) => { const env = cliChildEnv({ HOME: home, DECKENT_GLOBAL_HOME: folder, DECKENT_LANGUAGE: 'en', NO_COLOR: '1' }); delete env['DECKENT_HOME']; return env; };
  const envs = { [folders.a]: made(folders.a), [folders.b]: made(folders.b) }, envOf = (folder: string) => envs[folder]!;
  await applyPolicyTemplateInstallation(project, 'installation');
  // The template's own service identity stays: its shutdown grant names it.
  const configPath = join(project, '.deckent', 'config.json');
  await writeFile(configPath, JSON.stringify({ ...JSON.parse(await readFile(configPath, 'utf8')) as object, terminal: { scopeId: 'installation' },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['installation'], pollIntervalMs: 1000, failureBackoffMs: 1000 } }), { mode: 0o600 });
  // The person confirmed the encrypted store of their own folder before; the service runs on the other one.
  await adoptInstalledEnvelope(cli, project, envOf(folders.b), join(folders.b, 'config.json'));
  for (const folder of [folders.a, folders.b]) await writeFile(join(folder, 'config.json'), JSON.stringify({ secrets: { store: FILE } }), { mode: 0o600 });
  const opened = await openConfiguredAttemptStore(project, { env: envOf(folders.a) }), ledger = opened.path; opened.store.close(); clearConfigCache();
  const start = async (folder: string) => {
    const service = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: project, env: envOf(folder), stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
    children.add(service); service.stderr.resume(); await ready(service); return service;
  };
  const files = async (folder: string) => Object.fromEntries(await Promise.all((await readdir(folder)).filter(name => /^(config|secrets)/u.test(name)).sort()
    .map(async name => [name, await readFile(join(folder, name), 'utf8')])));
  const decisions = () => {
    const db = new DatabaseSync(ledger, { readOnly: true });
    try { return db.prepare('SELECT record FROM audit_events').all().filter(row => /"kind":"secret-(change|store-switch)"/u.test(String(row['record']))).length; } finally { db.close(); }
  };
  const switchStore = () => terminal(['secret', 'store', '--to', SEALED, '--scope', 'installation', '--json'], project, envOf(folders.b));
  const setKey = () => terminal(['secret', 'set', 'PROVIDER_TOKEN', '--main', '--scope', 'installation', '--json'], project, envOf(folders.b), [{ when: 'PROVIDER_TOKEN: ', send: `${CANARY}\r` }]);
  const service = await start(folders.a), before = { a: await files(folders.a), b: await files(folders.b) };
  for (const attempt of [switchStore, setKey]) {
    const refused = await attempt();
    expect(refused.code, refused.output).not.toBe(0);
    expect(refused.output).toContain('RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH');
    // Both folders and the way out are named; the key is not.
    for (const said of [folders.a, folders.b, 'deckent runtime restart']) expect(refused.output.replace(/\s+/gu, ' ')).toContain(said);
    expect(refused.output).not.toContain(CANARY);
    expect({ a: await files(folders.a), b: await files(folders.b) }).toEqual(before);
    expect(decisions()).toBe(0);
  }
  // The way out the refusal names, exactly as written, from the same terminal.
  const closed = new Promise(done => service.once('close', done)), restarted = await terminal(['runtime', 'restart'], project, envOf(folders.b), [{ when: 'Enter confirm', send: 'y' }]);
  expect(restarted.code, restarted.output).toBe(0); await closed;
  const described = await run(['runtime', 'describe', '--json'], project, envOf(folders.b)), pid = Number((JSON.parse(described.stdout) as { processId?: number }).processId);
  expect(pid).toBeGreaterThan(0); const running = () => { try { return process.kill(pid, 0); } catch { return false; } }; cleanup.push(async () => { if (running()) process.kill(pid, 'SIGTERM'); });
  const stored = await setKey(); expect(stored.code, stored.output).toBe(0);
  // The machine identity of this fixture reaches only a service started here, so the encrypted store's switch asks one on the same folder.
  process.kill(pid, 'SIGTERM'); await vi.waitFor(() => { expect(running()).toBe(false); }, { timeout: 15_000 }); await start(folders.b);
  const moved = await switchStore(); expect(moved.code, moved.output).toBe(0);
  expect(JSON.parse(await readFile(join(folders.b, 'config.json'), 'utf8'))).toMatchObject({ secrets: { store: SEALED } });
  expect(await legacyEnvelope(folders.b).get('PROVIDER_TOKEN')).toBe(CANARY);
  expect(await files(folders.a)).toEqual(before.a);
}, 120_000);
