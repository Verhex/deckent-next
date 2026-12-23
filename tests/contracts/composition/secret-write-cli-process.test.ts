import { spawn, type ChildProcess } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { clearConfigCache, resolveGlobalConfigPaths } from '#platform/index.js';
import { adoptInstalledEnvelope, startNeverWrittenEnvelope } from '../support/installed-envelope.js';
import { legacyEnvelope } from '../support/sealed-codec.js';
import { registerProviderConfig } from '#adapters/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { cliChildEnv } from '../support/child-env.js';
import { lastJson, runInTerminal } from '../support/terminal-cli.js';
import { personEnv } from '../support/person-env.js';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';

// SECRET-WRITE on the shipped processes: compiled `runtime serve` + compiled `deckent secret set|delete|list`. The value is typed at the
// hidden prompt of a real PTY (never argv; SEC-1, owner A48-D5: a change needs the service-held terminal witness, a piped one is refused); the change is decided by the fresh install's template v2 grant, audited in the ledger and stored in the file backend. A
// synthetic canary is searched in every byte the processes printed, in the ledger files and in the installation's state directory.
type Child = ChildProcess & { stdout: NonNullable<ChildProcess['stdout']>; stderr: NonNullable<ChildProcess['stderr']>; stdin: NonNullable<ChildProcess['stdin']> };
const CANARY = 'synthetic-canary-0b4d9f-not-a-real-key';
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
function run(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject); child.once('close', code => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

async function installation() {
  registerProviderConfig();
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-process-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'), home = join(root, 'home');
  await mkdir(project, { recursive: true }); await mkdir(home, { mode: 0o700 });
  await applyPolicyTemplateInstallation(project, 'installation');
  return { project, home };
}

it.skipIf(process.platform !== 'linux').each(['core.secret-store.file@1', 'core.secret-store.encrypted-file@1', 'core.secret-store.encrypted-file@1 never written'])('compiled CLI + service (%s): secret set/delete over the socket, value from stdin only, never printed, logged or recorded', async selected => {
  const neverWritten = selected.endsWith(' never written'), backend = selected.replace(' never written', '');
  const sealed = backend === 'core.secret-store.encrypted-file@1';
  const { project, home } = await installation();
  const env = cliChildEnv({ HOME: home, DECKENT_LANGUAGE: 'en', NO_COLOR: '1' }); delete env['DECKENT_HOME']; delete env['DECKENT_GLOBAL_HOME'];
  await writeFile(join(project, '.deckent', 'config.json'), JSON.stringify({ terminal: { scopeId: 'installation' },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['installation'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { inputMaxBytes: 262144, responseMaxBytes: 65536, maxConnections: 8, maxConcurrentRequests: 4, maxConcurrentExecutions: 1,
      headerTimeoutMs: 1000, responseTimeoutMs: 5000, shutdownGraceMs: 1000 } }), { mode: 0o600 });
  const globalPath = resolveGlobalConfigPaths(env).platformPath, globalRoot = dirname(globalPath);
  await mkdir(globalRoot, { recursive: true, mode: 0o700 }); await chmod(globalRoot, 0o700);
  if (sealed) {
    await (neverWritten ? startNeverWrittenEnvelope : adoptInstalledEnvelope)(cli, project, env, globalPath);
    const again = await runInTerminal([process.execPath, cli, 'secret', 'store', 'adopt', '--scope', 'installation'], project, personEnv(env));
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain('No new decision was made.');
    expect(again.output).not.toContain(neverWritten ? 'Start this encrypted store empty?' : 'Adopt this encrypted store as current?');
  }
  await writeFile(globalPath, JSON.stringify({ secrets: { store: backend } }), { mode: 0o600 });
  const opened = await openConfiguredAttemptStore(project, { env }); const ledger = opened.path, dataRoot = opened.layout.root;
  opened.store.close(); clearConfigCache();

  const service = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] }) as Child;
  children.add(service); let serviceOut = ''; service.stdout.on('data', chunk => { serviceOut += String(chunk); }); service.stderr.on('data', chunk => { serviceOut += String(chunk); });
  await ready(service);

  const printed: string[] = [];
  // SEC-1 × C-ADMIN (lead J2e): two layers, each pinned. From a pipe the CLI refuses `secret set` before stdin is read (SECRET_SET_TERMINAL_REQUIRED,
  // not the service code); a non-TTY caller that reaches the service directly is refused there (AUTHORITY_WITNESS_REQUIRED). Nothing stored or audited.
  const piped = await run(['secret', 'set', 'PROVIDER_TOKEN', '--scope', 'installation', '--json'], project, env, `${CANARY}\n`); printed.push(piped.stdout, piped.stderr);
  expect(piped.code).not.toBe(0); expect(piped.stdout + piped.stderr).toContain('SECRET_SET_TERMINAL_REQUIRED'); expect(piped.stdout + piped.stderr).not.toContain('AUTHORITY_WITNESS_REQUIRED');
  await expect(createConfiguredRuntimeClient(project, { env }).setSecret({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', value: CANARY }))
    .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  const set = await runInTerminal([process.execPath, cli, 'secret', 'set', 'PROVIDER_TOKEN', '--main', '--scope', 'installation', '--json'], project, personEnv(env), [{ when: 'PROVIDER_TOKEN: ', send: `${CANARY}\r` }]);
  printed.push(set.output);
  expect(set.code, set.output).toBe(0);
  expect(lastJson(set.output)).toEqual({ schemaVersion: 1, scopeId: 'installation', name: 'PROVIDER_TOKEN', action: 'set', backend, removed: null });
  if (sealed) {
    // SECRET-AT-REST: the service wrote a sealed store that opens with the installation key; no file of the root holds the value or the name.
    expect(await legacyEnvelope(globalRoot).get('PROVIDER_TOKEN')).toBe(CANARY);
    for (const entry of await readdir(globalRoot, { recursive: true })) {
      const bytes = await readFile(join(globalRoot, String(entry))).catch(() => null);
      expect(bytes?.includes(Buffer.from(CANARY)) ?? false, String(entry)).toBe(false);
      if (String(entry) === 'secrets.sealed.json') expect(bytes!.includes(Buffer.from('PROVIDER_TOKEN'))).toBe(false);
    }
    await expect(readFile(join(globalRoot, 'secrets.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    const stored = JSON.parse(await readFile(join(globalRoot, 'secrets.json'), 'utf8')) as { secrets: Record<string, string> };
    expect(stored.secrets).toEqual({ PROVIDER_TOKEN: CANARY });
  }
  const listed = await run(['secret', 'list', '--json'], project, env); printed.push(listed.stdout, listed.stderr);
  expect(JSON.parse(listed.stdout)).toMatchObject({ names: ['PROVIDER_TOKEN'] });
  // A value on argv is a usage refusal before anything is sent.
  const argv = await run(['secret', 'set', 'OTHER', CANARY, '--json'], project, env); printed.push(argv.stdout, argv.stderr);
  expect(argv.code).toBe(2);
  const pipedDelete = await run(['secret', 'delete', 'PROVIDER_TOKEN', '--scope', 'installation', '--json'], project, env); printed.push(pipedDelete.stdout, pipedDelete.stderr);
  expect(pipedDelete.code).not.toBe(0); expect(pipedDelete.stdout + pipedDelete.stderr).toContain('AUTHORITY_WITNESS_REQUIRED');
  const removed = await runInTerminal([process.execPath, cli, 'secret', 'delete', 'PROVIDER_TOKEN', '--scope', 'installation', '--json'], project, personEnv(env)); printed.push(removed.output);
  expect(lastJson(removed.output)).toMatchObject({ action: 'delete', removed: true });
  if (sealed) expect(await legacyEnvelope(globalRoot).listNames()).toEqual([]);
  else expect(JSON.parse(await readFile(join(globalRoot, 'secrets.json'), 'utf8'))).toEqual({ schemaVersion: 1, secrets: {} });

  const db = new DatabaseSync(ledger, { readOnly: true });
  let subjects: unknown[];
  try { subjects = db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => (JSON.parse(String(row['record'])) as { event: { subject: unknown } }).event.subject); }
  finally { db.close(); }
  expect(subjects).toEqual([expect.objectContaining({ kind: 'authority-change', action: 'apply', installer: expect.objectContaining({ basis: 'system-policy-rows', packageId: 'beuser-system-policy', dataRevision: 1 }) }),
    ...(sealed ? [{ kind: 'store-trust', action: neverWritten ? 'empty-start' : 'upgrade', targetDigest: expect.stringMatching(/^[a-f0-9]{64}$/u), ruleId: 'first-run-secret-switch' }] : []),
    { kind: 'audit-checkpoint', checkpointSequence: 1, previousDigest: null },
    ...['set', 'delete'].map(action => ({ kind: 'secret-change', action, name: 'PROVIDER_TOKEN', backend,
    decision: { effect: 'allow', ruleId: 'first-run-secret-store' } }))]);

  service.kill('SIGTERM'); await new Promise(done => service.once('close', done));
  // Canary scan: process output, the ledger files, and every file under the installation's data root (policy, audit, state, sockets).
  expect(printed.join('\n') + serviceOut).not.toContain(CANARY);
  const hits: string[] = [];
  for (const directory of [dirname(ledger), dataRoot]) {
    for (const entry of await readdir(directory, { recursive: true }).catch(() => [] as string[])) {
      const bytes = await readFile(join(directory, String(entry))).catch(() => null);
      if (bytes?.includes(Buffer.from(CANARY))) hits.push(join(directory, String(entry)));
    }
  }
  expect(hits).toEqual([]);
}, 120_000);

it.skipIf(process.platform !== 'linux')('upgrade refuses an unsafe parent before the card and explains the directory and mount checks without another adoption', async () => {
  const { project, home } = await installation();
  const env = personEnv({ HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global'), PATH: process.env.PATH, NO_COLOR: '1' });
  const config = resolveGlobalConfigPaths(env).platformPath;
  await mkdir(dirname(config), { mode: 0o700, recursive: true });
  await writeFile(config, JSON.stringify({ secrets: { store: 'core.secret-store.encrypted-file@1' } }), { mode: 0o600 });
  await legacyEnvelope(dirname(config)).set('DEMO', CANARY);
  await chmod(home, 0o777);
  for (const lang of ['en', 'tr']) {
    const result = await runInTerminal([process.execPath, cli, 'secret', 'store', 'adopt', '--scope', 'installation', '--lang', lang], project, env);
    expect(result.code, result.output).toBe(1);
    expect.soft(result.output).toContain('0700');
    expect.soft(result.output).toContain(lang === 'en' ? 'directory ownership' : 'dizin sahipliği');
    expect.soft(result.output).toContain(lang === 'en' ? 'mount' : 'başka bir disk bağlanmadığını');
    expect.soft(result.output).not.toMatch(/secret store adopt|\/provider|ChatGPT|Enter confirms/u);
    expect(result.output).not.toContain(CANARY);
  }
}, 60_000);
