import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { chmod, mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGlobalConfigPaths } from '../../src/platform/index.js';
import { hostBindingStrength } from '../contracts/support/binding-capability.js';

const exec = promisify(execFile);
const binary = fileURLToPath(new URL('../../dist/composition/core/cli/internal/entry.js', import.meta.url));
const roots: string[] = [];
async function fixture(kind: 'empty' | 'global-only' | 'project-override') {
  const root = await mkdtemp(join(tmpdir(), `deckent-${kind}-`)); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home'), xdg = join(home, '.config');
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'], HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, APPDATA: xdg, LOCALAPPDATA: xdg, NO_COLOR: '1' };
  const globalPath = resolveGlobalConfigPaths(env).platformPath;
  await mkdir(project); await mkdir(dirname(globalPath), { recursive: true });
  if (kind !== 'empty') await writeFile(globalPath, '{"projectName":"global-project","language":"tr"}');
  if (kind === 'project-override') {
    await mkdir(join(project, '.deckent'));
    await writeFile(join(project, '.deckent/config.json'), '{"projectName":"project-override","language":"en"}');
  }
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) => exec(process.execPath, [binary, ...args], { cwd: project, env: { ...env, ...extra }, timeout: 15_000, maxBuffer: 1024 * 1024 });
  return { project, run, env, root };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function settledReads<T>(reads: readonly Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(reads);
  return results.map(result => { if (result.status === 'rejected') throw result.reason; return result.value; });
}

describe('K1 real binary journeys', () => {
  it('reports a malformed global file once, before key lookup, with the latest backup when available', async () => {
    const f = await fixture('empty'), path = resolveGlobalConfigPaths(f.env).platformPath;
    const broken = '{"language":', backup = `${path}.bak.2026-12-20T10-00-00.000Z.11111111-1111-4111-8111-111111111111`;
    await writeFile(path, broken);
    await writeFile(`${path}.bak.unrelated`, '{}');
    const failure = async (args: string[]) => {
      const result = await f.run(['config', ...args]).catch((error: { code: number; stdout: string; stderr: string }) => error);
      expect(result).toMatchObject({ code: 78, stdout: '' });
      expect(result.stderr.trim().split('\n')).toHaveLength(1);
      return result.stderr.trim();
    };
    const get = await failure(['get', 'language', '--global', '--lang', 'tr']);
    expect(get).toContain(path);
    expect(get).toContain('düzeltin');
    expect(get).not.toContain('.bak.');
    await writeFile(backup.replace('12-20', '12-19'), '{}');
    await writeFile(backup, '{"language":"en"}');
    const explain = await failure(['explain', '--lang', 'en']);
    expect(explain).toContain(`"${path}"`);
    expect(explain).toContain('restore');
    expect(explain).toContain(backup);
    expect(JSON.parse(await failure(['explain', 'language', '--json', '--lang', 'tr']))).toMatchObject({
      code: 'CONFIG_READ_IO_HOLD', message: expect.stringContaining('geri yükleyin'), params: { path, backupPath: backup },
    });
    expect(await readFile(path, 'utf8')).toBe(broken);
  });
  it.each([['empty', 'deckent-project'], ['global-only', 'global-project'], ['project-override', 'project-override']] as const)(
    'reads effective config in %s fixture, in human and JSON formats', async (kind, expected) => {
      const f = await fixture(kind);
      const [human, projected, full, language] = await settledReads([
        f.run(['config', 'get', 'projectName']), f.run(['config', 'get', 'projectName', '--json']),
        f.run(['config', 'get', '--json']), f.run(['config', 'get', 'language', '--json'], { DECKENT_LANGUAGE: 'tr' }),
      ]);
      expect(human.stdout.trim()).toBe(expected);
      expect(JSON.parse(projected.stdout)).toBe(expected);
      expect(JSON.parse(full.stdout)).toMatchObject({ schema_version: 4, projectName: expected });
      expect(JSON.parse(language.stdout)).toBe('tr');
  });
  it('rejects legacy migration and aliases without altering config bytes', async () => {
    const f = await fixture('project-override'), path = join(f.project, '.deckent/config.json');
    const before = await readFile(path, 'utf8');
    await expect(f.run(['config', 'migrate', '--json'])).rejects.toMatchObject({ code: 2, stdout: '' });
    expect(await readFile(path, 'utf8')).toBe(before);
    await writeFile(path, '{"outputMode":"json"}');
    await expect(f.run(['config', 'get', '--json'])).rejects.toMatchObject({ code: 78, stdout: '' });
    expect(await readFile(path, 'utf8')).toBe('{"outputMode":"json"}');
  });
  it('wires company-only doctor JSON v2 through the real binary', async () => {
    const f = await fixture('project-override');
    // The fixture's installation directory (~/.deckent) is not owner-only, as a hand-made or pre-0da9f0d6 directory can be: pinned here so the
    // leftover report below does not depend on the umask.
    await chmod(dirname(resolveGlobalConfigPaths(f.env).platformPath), 0o755); await chmod(join(f.project, '.deckent'), 0o755);
    const checked = await f.run(['doctor', '--json']).then(value => ({ ...value, code: 0 }), error => error);
    expect(checked.code).toBe(78);
    const result = JSON.parse(checked.stdout);
    expect(result).toMatchObject({ schemaVersion: 2, principal: { assurance: 'os-user', provenance: 'cli' }, company: { companyId: 'default' }, status: 'degraded', startability: { status: 'blocked' }, policyTemplate: null, policyAdministration: null, modelInvocationDelivery: [] });
    // Doctor JSON 2 grows only by additive fields (shellRealm, poolReadiness before; wave 1: imageRefresh for WORKER-AUTO-REFRESH and
    // installationBinding for VERIFY-ENV, both always present, null when unwired or unreadable; alpha.35 P0: policyAdministration, null without a
    // terminal scope; Node floor 24.22.0: node; alpha.56 U2: ownerBaseline and BP: providerSpending, both null without a terminal scope;
    // alpha.64 SETUPUX: codingRepository, the read-only coding-folder observation; beta.2: summary, the counts /doctor and CLI doctor share).
    expect(Object.keys(result).sort()).toEqual(['auditIntegrity', 'codingRepository', 'company', 'environment', 'host', 'hostMemory', 'imageRefresh', 'installationBinding', 'modelInvocationDelivery', 'node', 'ownerBaseline', 'paths', 'platform', 'policyAdministration', 'policyTemplate', 'poolReadiness', 'principal', 'providerSpending', 'recoveryFiles', 'schemaVersion', 'scope', 'secretStore', 'serviceConfig', 'shellRealm', 'startability', 'status', 'summary', 'workerKinds']);
    expect({ ownerBaseline: result.ownerBaseline, providerSpending: result.providerSpending }).toEqual({ ownerBaseline: null, providerSpending: null });
    // beta.1 SETUPFACT: workerKinds is always present; this fixture admitted no worker image, so no kind is listed.
    expect(result.workerKinds).toEqual([]);
    // No refresh ever ran in this installation (no Docker execution): nothing is claimed.
    expect(result.imageRefresh).toEqual({ status: 'unknown', reason: null, imageVersion: null });
    // Binding v2 (wave 2): the doctor reports the strength and source this host reaches by the product's own capture and whether company
    // config requires machine strength (default false); no identity value or digest is shown.
    const strength = await hostBindingStrength();
    const filesystemIdentity = expect.objectContaining({ status: expect.stringMatching(/^(available|unavailable)$/u) });
    expect(result.installationBinding).toEqual(strength === 'machine' ? { capability: 'supported', strength: 'machine', source: 'platform', required: false, filesystemIdentity }
      : strength === 'weak' ? { capability: 'supported', strength: 'weak', source: 'location', required: false, filesystemIdentity }
        : strength === 'unsupported' ? { capability: 'unsupported', strength: null, source: null, required: false, filesystemIdentity } : null);
    if (result.installationBinding) expect(result.installationBinding.filesystemIdentity).not.toHaveProperty('value');
    // SECRET-K1: the selected store (default: the environment) is reported without resolving any reference, in JSON and as a human line.
    // SECRET-STORE-SWITCH (Astra 2456 N2): the other Core stores that cannot be listed now (here: the installation directory is not private,
    // so the file stores refuse it as unsafe) are `unverified`, never counted as empty; names are never read or shown.
    // SECRET env guard (0805e626): with the environment store selected, doctor names any environment-held secret also kept in a file store (none here).
    expect(result.secretStore).toEqual({ schemaVersion: 1, backend: 'core.secret-store.env@1', writable: false, enumerable: false, status: 'ready', code: null,
      envGuard: { 'core.secret-store.file@1': { names: [], code: null }, 'core.secret-store.encrypted-file@1': { names: [], code: null } },
      // U1 S1: each unverified store carries its typed refusal, and the open installation root it lives in is named with its mode.
      leftover: { backends: [], entries: 0, unverified: ['core.secret-store.file@1', 'core.secret-store.encrypted-file@1'],
        codes: { 'core.secret-store.file@1': 'SECRET_STORE_UNSAFE', 'core.secret-store.encrypted-file@1': 'SECRET_STORE_UNSAFE' } },
      globalRoot: { path: dirname(resolveGlobalConfigPaths(f.env).platformPath), mode: process.platform === 'win32' ? expect.any(String) : '0755' },
      // FIX8b: on Linux the ChatGPT sign-in custody row; with a non-encrypted store selected it only says to switch the store (no host probe).
      ...(process.platform === 'linux' ? { personalCustody: { status: 'store' } } : {}) });
    expect(result.shellRealm).toMatchObject({ schemaVersion: 1 });
    // S1 D2/D4 (backup): no stale restore stage; the project's .deckent directory is named with its mode (here open, so doctor would say chmod 700).
    expect(result.recoveryFiles).toMatchObject({ leftovers: [], installationDirectory: { path: expect.stringMatching(/[\\/]project[\\/]\.deckent$/u) } });
    if (process.platform !== 'win32') expect(result.recoveryFiles.installationDirectory.mode).toBe('0755');
    expect(result.poolReadiness).toEqual({ status: 'unconfigured', drift: null });
    expect(Object.keys(result.principal).sort()).toEqual(['assurance', 'id', 'identityClass', 'provenance', 'verifiedBy']);
    expect(result.company).toEqual({ companyId: 'default' });
    expect(result.host.cpuCores).toBeGreaterThan(0); expect(result.host.recommendedMaxWorkers).toBeGreaterThan(0);
    // F12: the human text carries the same overall verdict as the JSON (here degraded: startability is blocked).
    // The no-pool summary names installation health and gives the worker blocker separately.
    expect((await f.run(['doctor', '--verbose']).catch(error => error)).stdout).toMatch(/^Installation health: needs attention · \d+ error\(s\)[^\n]*\nThe first worker cannot start because no worker pool is set up\. · Run deckent, then open \/setup\./u);
    expect(result.host.workerBasis).toMatchObject({ cpuBased: expect.any(Number), memoryBased: expect.any(Number), workerMemoryEstimateMB: expect.any(Number), recommended: result.host.recommendedMaxWorkers });
    expect((await f.run(['doctor', '--verbose'], { DECKENT_LANG: 'tr' }).catch(error => error)).stdout).toContain('Önerilen işçi');
    expect((await f.run(['doctor', '--verbose', '--lang', 'tr']).catch(error => error)).stdout).toContain('Bellek:');
    expect((await f.run(['doctor', '--verbose', '--lang', 'tr']).catch(error => error)).stdout).toContain('Gizli anahtar deposu: core.secret-store.env@1 (ready)');
  });
  it('shows the configured company in doctor JSON and rejects an invalid company id as a typed config error without changing bytes', async () => {
    const f = await fixture('project-override'), path = join(f.project, '.deckent/config.json');
    expect(JSON.parse((await f.run(['doctor', '--json']).catch(error => error)).stdout)).toMatchObject({ schemaVersion: 2, company: { companyId: 'default' }, status: 'degraded', startability: { status: 'blocked' } });
    expect(JSON.parse((await f.run(['config', 'get', 'company.id', '--json'])).stdout)).toBe('default');
    await writeFile(path, '{"company":{"id":"acme-tr"}}');
    expect(JSON.parse((await f.run(['doctor', '--json']).catch(error => error)).stdout).company).toEqual({ companyId: 'acme-tr' });
    for (const invalid of ['{"company":{"id":"../outside"}}', '{"company":{"id":"Acme"}}', '{"company":{"id":"acme","site":"x"}}']) {
      await writeFile(path, invalid);
      try { await f.run(['doctor', '--json']); expect.fail('must reject'); }
      catch (error) {
        expect(error).toMatchObject({ code: 78, stdout: '' });
        expect(JSON.parse((error as { stderr: string }).stderr).code).toBe('CONFIG_VALIDATION');
      }
      expect(await readFile(path, 'utf8')).toBe(invalid);
    }
  });
  it('returns usage=2/config=78 and keeps structured diagnostics on stderr', async () => {
    const f = await fixture('project-override');
    await expect(f.run(['config', 'get', 'missing', '--json'])).rejects.toMatchObject({ code: 2, stdout: '' });
    await writeFile(join(f.project, '.deckent/config.json'), '{"schema_version":99}');
    try { await f.run(['config', 'get', '--json']); expect.fail('must reject'); }
    catch (error) { expect(error).toMatchObject({ code: 78, stdout: '' }); expect(JSON.parse((error as { stderr: string }).stderr).code).toBe('CONFIG_VERSION_UNSUPPORTED'); }
  });
  it.each(['global', 'project'] as const)('rejects config v2 at the real %s ingress without changing bytes', async placement => {
    const f = await fixture('project-override');
    const path = placement === 'global' ? resolveGlobalConfigPaths(f.env).platformPath : join(f.project, '.deckent/config.json');
    const bytes = '{"schema_version":2,"company":{"id":"acme"}}';
    await writeFile(path, bytes);
    try { await f.run(['doctor', '--json']); expect.fail('must reject'); }
    catch (error) {
      expect(error).toMatchObject({ code: 78, stdout: '' });
      expect(JSON.parse((error as { stderr: string }).stderr).code).toBe('CONFIG_VERSION_UNSUPPORTED');
    }
    expect(await readFile(path, 'utf8')).toBe(bytes);
  });
  it.each(['global', 'project', 'both'] as const)('rejects removed provider limits through the real CLI in %s config without changing bytes', async placement => {
    const f = await fixture('project-override');
    const projectPath = join(f.project, '.deckent/config.json'), globalPath = resolveGlobalConfigPaths(f.env).platformPath;
    const authored = JSON.stringify({ provider_limits: { schemaVersion: 1, policies: [{ selector: { provider: 'fixture' },
      values: { warnAtRatio: 0.5, blockAtRatio: 0.8 } }] } });
    const paths = placement === 'both' ? [globalPath, projectPath] : [placement === 'global' ? globalPath : projectPath];
    for (const path of paths) await writeFile(path, authored);
    try { await f.run(['config', 'get', '--json']); expect.fail('must reject unenforced limits'); }
    catch (error) {
      expect(error).toMatchObject({ code: 78, stdout: '' });
      expect(JSON.parse((error as { stderr: string }).stderr).code).toBe('CONFIG_VALIDATION');
    }
    for (const path of paths) expect(await readFile(path, 'utf8')).toBe(authored);
  });
  it('renders errors using the effective config locale and lets explicit language override it', async () => {
    const f = await fixture('global-only');
    await expect(f.run(['config', 'get', 'absent'])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('Bilinmeyen config anahtarı') });
    await expect(f.run(['config', 'get', 'absent', '--lang', 'en'])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('Unknown configuration key') });
    await expect(f.run(['config', 'get', 'absent', '--lang', 'tr', '--json'])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('Bilinmeyen config anahtarı') });
  });
});


describe('K1 blocking review reproductions', () => {
  it.each([undefined, 'projectName', 'admission', 'admission.registry', 'admission.registry.brain', 'admission.registry.overrides.sample'])(
    'never exposes a resolved secret value at %s in human/JSON config output', async key => {
    const f = await fixture('project-override'), secret = 'supersecret-value-42';
    Object.assign(f.env, { API_TOKEN: secret });
    // Config schema 4 retired `providers` (CONFIG-SURFACE); a kernel leaf and the free-form `admission.registry` subtree carry the references now.
    // SEC-3: only the installation (global) layer may hold a $DECK reference; the project layer keeps a clean override.
    await writeFile(resolveGlobalConfigPaths(f.env).platformPath, JSON.stringify({ projectName: '$DECK:API_TOKEN', language: 'tr', admission: { registry: { brain: '$DECK:API_TOKEN',
      overrides: { sample: '$DECK:API_TOKEN' } }, poolId: 'pool', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order' } }));
    await writeFile(join(f.project, '.deckent/config.json'), JSON.stringify({ language: 'en' }));
    const results = await settledReads([[], ['--json']].map(format => f.run(['config', 'get', ...(key ? [key] : []), ...format])));
    for (const [index, result] of results.entries()) {
        expect(result.stdout + result.stderr).not.toContain(secret);
        expect(result.stdout).toContain('[REDACTED]');
        if (index === 1) expect(() => JSON.parse(result.stdout)).not.toThrow();
    }
  });
  it('recovers after a real writer process crashes and emits the typed warning on stderr', async () => {
    const f = await fixture('project-override'), path = join(f.project, '.deckent/config.json');
    const module = new URL('../../dist/platform/index.js', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      `const {withConfigWriteLock}=await import(${JSON.stringify(module)}); await withConfigWriteLock(process.argv[1],async()=>{process.stdout.write('ready');await new Promise(()=>setInterval(()=>{},1000));});`, path],
    { cwd: f.project, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
      await Promise.race([once(child.stdout, 'data'), closed.then(() => { throw new Error('writer exited before taking lock'); })]);
      child.kill('SIGKILL'); await closed;
      await writeFile(path, '{broken');
      const result = await f.run(['config', 'get', '--json', '--lang', 'tr']);
      expect(JSON.parse(result.stdout)).toMatchObject({ schema_version: 4 });
      expect(result.stderr.trim().split('\n').map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
        code: 'CONFIG_LOCK_STALE_RECLAIMED', message: expect.stringContaining('kilidi geri alındı'),
      }));
      expect(JSON.parse(await readFile(path, 'utf8')).schema_version).toBe(4);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed; }
  });
  it('returns actionable structured diagnostics for an old live lock without stealing it', async () => {
    const f = await fixture('project-override'), lock = join(f.project, '.deckent/config.json.write-lock');
    await writeFile(lock, JSON.stringify({ pid: process.pid, createdAt: new Date(Date.now() - 3600_000).toISOString() }));
    await writeFile(join(f.project, '.deckent/config.json'), '{broken');
    try { await f.run(['config', 'get', '--json']); expect.fail('live writer must block'); }
    catch (error) {
      expect(error).toMatchObject({ code: 78, stdout: '' });
      expect(JSON.parse((error as { stderr: string }).stderr)).toMatchObject({ code: 'CONFIG_WRITE_LOCKED', params: { path: lock, pid: process.pid, ageSeconds: expect.any(Number) } });
    }
    expect(JSON.parse(await readFile(lock, 'utf8')).pid).toBe(process.pid);
  });
  it('keeps separate writer processes mutually exclusive during stale recovery', async () => {
    const f = await fixture('project-override'), path = join(f.project, '.deckent/config.json');
    const dead = await exec(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
    await writeFile(`${path}.write-lock`, JSON.stringify({ pid: Number(dead.stdout) }));
    const module = new URL('../../dist/platform/index.js', import.meta.url).href;
    const witness = join(f.project, 'active-writer');
    const script = `const {withConfigWriteLock}=await import(${JSON.stringify(module)});
      const {open,unlink}=await import('node:fs/promises');
      await withConfigWriteLock(process.argv[1],async()=>{
        const f=await open(process.argv[2],'wx');
        await new Promise(r=>setTimeout(r,25)); await f.close(); await unlink(process.argv[2]);
      });`;
    await Promise.all(Array.from({ length: 6 }, () => exec(process.execPath, ['--input-type=module', '-e', script, path, witness], { cwd: f.project, env: f.env, timeout: 10_000 })));
    const retained = (await readdir(join(f.project, '.deckent'))).filter(name => name.includes('.stale-'));
    expect(retained.filter(name => !name.endsWith('.reclaimed'))).toHaveLength(1);
    expect(retained.filter(name => name.endsWith('.reclaimed'))).toHaveLength(1);
  });

});
