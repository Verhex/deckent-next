import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertReplaceable } from '../../../scripts/build-dist.mjs';
import { publicKeyOf, signToFiles, keygen, openSigner, privateKeyPath, releaseAgentPackage, shipsAgentAsset } from '../../../scripts/agent-package.mjs';
import { firstAgentsRoot, keylessProduct, signedFirstAgents } from '../../fixtures/first-agents.js';

// A file system that accepts a 0600 request and keeps another mode, as FAT, exFAT and a Windows drive under WSL do: `open` or `write` says when it shows.
const disk = vi.hoisted(() => ({ loosens: null as 'open' | 'write' | null, writes: [] as string[], full: false }));
vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>();
  return { ...real, openSync: (...args: Parameters<typeof real.openSync>) => { const fd = real.openSync(...args); if (disk.loosens === 'open') real.fchmodSync(fd, 0o777); return fd; },
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => { disk.writes.push(String(args[1])); if (disk.full && String(args[1]).startsWith('{\n  "keyId"')) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); real.writeFileSync(...args); if (disk.loosens === 'write') real.fchmodSync(args[0] as number, 0o644); } };
});
const roots: string[] = [], SOURCES = 'assets/agent-catalog/first-agents', RECORD = 'src/engine/core/hub-client/internal/first-agents.json', BUNDLE = 'assets/agent-catalog/first-agents.bundle.json';
afterEach(async () => { disk.loosens = null; disk.full = false; disk.writes = []; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const temporary = async () => { const root = await mkdtemp(join(tmpdir(), 'dn-agent-package-')); roots.push(root); return root; };

describe('the private key', () => {
  it.skipIf(process.platform === 'win32')('goes only to a new 0600 file, and the answer carries public facts only', async () => {
    const path = join(await temporary(), 'publisher.pem'), made = await keygen(path) as object, text = await readFile(path, 'utf8');
    expect(Object.keys(made)).toEqual(['keyFile', 'publicKey', 'keyId']); expect(JSON.stringify(made)).not.toContain(text.split('\n')[1]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(keygen(path)).rejects.toThrow('the file exists'); expect(await readFile(path, 'utf8')).toBe(text);
  });
  it.skipIf(process.platform === 'win32')('is not made where the folder does not keep private permissions: the key never reaches the disk and no file stays', async () => {
    const root = await temporary(), path = join(root, 'publisher.pem'), kept = join(root, 'other.pem'); await writeFile(kept, 'mine'); disk.loosens = 'open';
    await expect(keygen(path)).rejects.toThrow('does not keep private file permissions'); expect(disk.writes).toEqual([]); expect(await readdir(root)).toEqual(['other.pem']);
    await expect(keygen(kept)).rejects.toThrow('the file exists'); expect(await readFile(kept, 'utf8')).toBe('mine');
  });
  it.skipIf(process.platform === 'win32')('is removed again when the permissions change while it is written, and the message holds no key', async () => {
    const root = await temporary(); disk.loosens = 'write'; const error = await keygen(join(root, 'publisher.pem')).catch((thrown: unknown) => thrown as Error) as Error;
    expect(error.message).toContain('does not keep private file permissions'); expect(disk.writes).toHaveLength(1); expect(error.message).not.toContain(disk.writes[0]!.split('\n')[1]); expect(await readdir(root)).toEqual([]);
  });
  it.skipIf(process.platform === 'win32')('a backup read back gives the same public facts and nothing private; one that others can read is refused', async () => {
    const root = await temporary(), made = await keygen(join(root, 'publisher.pem')), copy = join(root, 'copy.pem'); await writeFile(copy, await readFile(made.keyFile), { mode: 0o600 });
    expect(await publicKeyOf(copy)).toEqual({ publicKey: made.publicKey, keyId: made.keyId });
    await chmod(copy, 0o644); await expect(publicKeyOf(copy)).rejects.toThrow('readable by others');
  });
  it('never goes into a Git work tree: this one, another one, or one behind a link', async () => {
    const root = await temporary(), other = join(root, 'other'); await mkdir(join(other, 'deep'), { recursive: true }); await writeFile(join(other, '.git'), 'gitdir: elsewhere');
    for (const path of ['publisher.pem', 'assets/publisher.pem', join(other, 'deep/publisher.pem')]) { await expect(keygen(path)).rejects.toThrow('inside a Git work tree'); expect(existsSync(path)).toBe(false); }
    if (process.platform === 'win32') return;
    await symlink(process.cwd(), join(root, 'link')); expect(() => privateKeyPath(join(root, 'link/publisher.pem'))).toThrow('inside a Git work tree');
  });
  it.skipIf(process.platform === 'win32')('is not read or made through a link as its last name, and a missing folder or file says what to do', async () => {
    const root = await temporary(), path = join(root, 'publisher.pem'), link = join(root, 'link.pem'), dangling = join(root, 'dangling.pem'); await keygen(path);
    await symlink(path, link); await expect(openSigner(link)).rejects.toThrow('not a link'); await expect(keygen(link)).rejects.toThrow('the file exists');
    await symlink(join(root, 'elsewhere.pem'), dangling); await expect(keygen(dangling)).rejects.toThrow('the file exists'); expect(existsSync(join(root, 'elsewhere.pem'))).toBe(false);
    await expect(keygen(join(root, 'none/publisher.pem'))).rejects.toThrow('unlock the drive first'); await expect(openSigner(join(root, 'none.pem'))).rejects.toThrow('there is no key file');
  });
  it.skipIf(process.platform === 'win32')('is not used while others can read it', async () => {
    const path = join(await temporary(), 'publisher.pem'), { keyId } = await keygen(path); expect((await openSigner(path)).keyId).toBe(keyId);
    await chmod(path, 0o644); await expect(openSigner(path)).rejects.toThrow('readable by others');
  });
});

describe.skipIf(process.platform === 'win32')('signing into files', () => {
  const setup = async () => { const root = await temporary(), key = join(root, 'publisher.pem'); await keygen(key); return { dir: root, root: firstAgentsRoot, key, name: 'Test', out: join(root, 'b.json'), values: join(root, 'v.json'), atMs: 100 }; };
  it('writes the package and its values; signing again changes neither file and says what to do', async () => {
    const { dir, ...f } = await setup(), made = await signToFiles(f), before = await Promise.all([f.out, f.values].map(path => readFile(path, 'utf8')));
    expect(JSON.parse(before[1]!)).toEqual({ keyId: made.keyId, manifestDigest: made.manifestDigest, publisher: made.publisher, released: [] });
    expect(await releaseAgentPackage(firstAgentsRoot, { bundle: f.out, record: { ...keylessProduct, manifestDigest: made.manifestDigest, publisher: made.publisher } })).toMatchObject({ shipped: true, keyId: made.keyId });
    for (const again of [f, { ...f, out: join(dir, 'b2.json') }, { ...f, values: join(dir, 'v2.json') }]) await expect(signToFiles({ ...again, atMs: 200 })).rejects.toThrow('give new file names');
    expect(await Promise.all([f.out, f.values].map(path => readFile(path, 'utf8')))).toEqual(before); expect((await readdir(dir)).sort()).toEqual(['b.json', 'publisher.pem', 'v.json']);
  });
  it('refuses one file for both and a missing folder before it signs', async () => {
    const { dir, ...f } = await setup(); await expect(signToFiles({ ...f, values: f.out })).rejects.toThrow('two different files');
    await expect(signToFiles({ ...f, values: join(dir, 'none/v.json') })).rejects.toThrow('unlock the drive first'); expect(await readdir(dir)).toEqual(['publisher.pem']);
  });
  it('a full disk while the values are written leaves neither file', async () => {
    const { dir, ...f } = await setup(); disk.full = true; await expect(signToFiles(f)).rejects.toThrow('ENOSPC'); expect(await readdir(dir)).toEqual(['publisher.pem']);
  });
});
it('build-dist replaces only its own output and names a free folder', async () => {
  const root = await temporary(), at = (name: string) => join(root, name); for (const name of ['built/bwrap', 'own', 'foreign']) await mkdir(at(name), { recursive: true });
  await writeFile(at('own/summary.json'), '{}'); await writeFile(at('foreign/mine.txt'), 'mine');
  expect(() => assertReplaceable(at('built'))).toThrow('--out .pack/dist'); expect(() => assertReplaceable(at('foreign'))).toThrow('remove that folder'); for (const name of ['own', 'absent']) expect(() => assertReplaceable(at(name))).not.toThrow();
});

describe('the release gate', () => {
  const release = async () => {
    const root = await temporary(), signed = await signedFirstAgents(), put = async (path: string, data: string | Uint8Array) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), data); };
    await cp(join(firstAgentsRoot, SOURCES), join(root, SOURCES), { recursive: true }); await put(RECORD, JSON.stringify(signed.product)); await put(BUNDLE, signed.bytes);
    return { root, signed, put };
  };
  it('without a publisher key nothing ships and the reason is said', async () => {
    const gate = await releaseAgentPackage(undefined, { record: keylessProduct }); expect(gate).toEqual({ shipped: false, reason: expect.stringContaining('no publisher key') });
    expect(['assets', 'assets/model-catalog', 'assets/agent-catalog', BUNDLE, `${SOURCES}/source.json`].map(path => shipsAgentAsset(path, gate))).toEqual([true, true, false, false, false]);
  });
  it('a package the recorded key signed ships, without its unsigned sources', async () => {
    const f = await release(), gate = await releaseAgentPackage(f.root); expect(gate).toMatchObject({ shipped: true, version: '1.0.0', manifestDigest: f.signed.product.manifestDigest, keyId: f.signed.keyId });
    expect([BUNDLE, SOURCES].map(path => shipsAgentAsset(path, gate))).toEqual([true, false]);
  });
  it.skipIf(process.platform === 'win32')('a changed publisher key goes the documented way: every earlier version ships, checked against its own key and digest, and one that is missing, different, a link or not listed stops the release', async () => {
    const root = await temporary(), early = 'assets/agent-catalog/first-agents-earlier', at = (path: string) => join(root, path), file = (version: string) => `${early}/${version}.bundle.json`;
    const put = async (path: string, data: string | Uint8Array) => { await mkdir(dirname(at(path)), { recursive: true }); await writeFile(at(path), data); }, record = async () => JSON.parse(await readFile(at(RECORD), 'utf8')) as Record<string, unknown> & { released: { version: string }[] };
    await cp(join(firstAgentsRoot, SOURCES), at(SOURCES), { recursive: true }); await put(RECORD, JSON.stringify(keylessProduct)); const [a, b] = [await keygen(at('a.pem')), await keygen(at('b.pem'))];
    const bump = async (version: string) => { for (const path of [`${SOURCES}/source.json`, RECORD]) await put(path, JSON.stringify({ ...JSON.parse(await readFile(at(path), 'utf8')) as object, version })); };
    const sign = (version: string, key: { keyFile: string }) => signToFiles({ root, key: key.keyFile, name: 'Test', out: at(`${version}.json`), values: at(`${version}.values.json`), atMs: 200 });
    // What the person does with the two files: the bundle takes its place and the public values go into the record.
    const apply = async (version: string) => { const { keyId: _id, ...values } = JSON.parse(await readFile(at(`${version}.values.json`), 'utf8')) as Record<string, unknown>; void _id; await put(BUNDLE, await readFile(at(`${version}.json`))); await put(RECORD, JSON.stringify({ ...await record(), ...values })); };
    await sign('1.0.0', a); await apply('1.0.0'); expect(await releaseAgentPackage(root)).toMatchObject({ shipped: true, keyId: a.keyId });
    // What shipped is its exact bytes: lost before it was kept, or still validly signed but one byte longer, it is no base for the next version.
    const first = await readFile(at(BUNDLE)), longer = Buffer.concat([first, Buffer.from('\n')]), signed = await record(); await bump('1.1.0');
    await rm(at(BUNDLE)); await expect(sign('1.1.0', b)).rejects.toThrow(`${BUNDLE} is missing`);
    await put(BUNDLE, longer); await put(file('1.0.0'), longer); await expect(sign('1.1.0', b)).rejects.toThrow('not the exact package');
    await put(BUNDLE, first); await rm(at(early), { recursive: true }); await put(RECORD, JSON.stringify({ ...signed, version: '1.1.0', manifestDigest: 'e'.repeat(64) })); await expect(sign('1.1.0', b)).rejects.toThrow('not the exact package');
    await put(RECORD, JSON.stringify(signed)); await bump('1.0.0'); await put(BUNDLE, longer); await expect(releaseAgentPackage(root)).rejects.toThrow('not the exact package'); await put(BUNDLE, first);
    for (const [version, before, key] of [['1.1.0', '1.0.0', b], ['1.2.0', '1.1.0', b]] as const) {
      await bump(version); await expect(sign(version, key)).rejects.toThrow(`copy ${BUNDLE} to ${file(before)}`); await put(file(before), await readFile(at(BUNDLE)));
      await sign(version, key); await apply(version);
    }
    const gate = await releaseAgentPackage(root); expect(gate).toMatchObject({ shipped: true, version: '1.2.0', keyId: b.keyId });
    expect((await record()).released).toMatchObject([{ version: '1.0.0', publisher: { publicKey: a.publicKey } }, { version: '1.1.0', publisher: { publicKey: b.publicKey } }]);
    expect([early, file('1.0.0'), file('1.1.0'), `${early}/notes.txt`].map(path => shipsAgentAsset(path, gate))).toEqual([true, true, true, false]);
    const old = await readFile(at(file('1.0.0'))), stops = async (why: string) => { await expect(releaseAgentPackage(root)).rejects.toThrow(why); await rm(at(file('1.0.0')), { force: true }); await put(file('1.0.0'), old); await releaseAgentPackage(root); };
    await rm(at(file('1.0.0'))); await stops('1.0.0.bundle.json is missing');
    await put(file('1.0.0'), await readFile(at(file('1.1.0')))); await stops('1.0.0.bundle.json is not the package that was released');
    await rm(at(file('1.0.0'))); await symlink(at('1.0.0.json'), at(file('1.0.0'))); await stops('1.0.0.bundle.json is not a regular file');
    const whole = await record(); await put(RECORD, JSON.stringify({ ...whole, released: whole.released.slice(1) })); await expect(releaseAgentPackage(root)).rejects.toThrow('1.0.0.bundle.json is not in the list');
    await put(RECORD, JSON.stringify({ ...whole, released: whole.released.map(row => ({ ...row, publisher: whole.publisher })) })); await expect(releaseAgentPackage(root)).rejects.toThrow('1.0.0.bundle.json');
  });
  it('a missing package, another key\'s package or sources changed after signing stop the release', async () => {
    const missing = await release(); await rm(join(missing.root, BUNDLE)); await expect(releaseAgentPackage(missing.root)).rejects.toThrow('is missing');
    const wrong = await release(); await wrong.put(BUNDLE, (await signedFirstAgents()).bytes); await expect(releaseAgentPackage(wrong.root)).rejects.toThrow('does not match the product record');
    const stale = await release(), skill = `${SOURCES}/skills/bounded-work/SKILL.md`; await stale.put(skill, `${await readFile(skill, 'utf8')}\nOne more rule.\n`);
    await expect(releaseAgentPackage(stale.root)).rejects.toThrow('changed after signing');
  });
  it.each(['title', 'description', 'license', 'provenance'])('a %s changed after signing stops the release', async field => {
    const f = await release(), path = `${SOURCES}/source.json`, source = JSON.parse(await readFile(join(firstAgentsRoot, path), 'utf8')) as Record<string, unknown>;
    await f.put(path, JSON.stringify({ ...source, [field]: field === 'provenance' ? { ...source.provenance as object, sourceRevision: 'other' } : 'MIT' })); await expect(releaseAgentPackage(f.root)).rejects.toThrow('changed after signing');
  });
});
it('the sources name no model, provider, tool or permission', async () => {
  const source = JSON.parse(await readFile(`${SOURCES}/source.json`, 'utf8')) as { skills: string[]; agents: object[] };
  for (const agent of source.agents) expect(Object.keys(agent).sort()).toEqual(['agentId', 'name', 'persona', 'skills', 'workClassHints']);
  for (const text of [JSON.stringify(source.agents), ...await Promise.all(source.skills.map(name => readFile(`${SOURCES}/skills/${name}/SKILL.md`, 'utf8')))]) expect(text).not.toMatch(/claude|gpt|codex|openai|anthropic|gemini|allowed-tools|\bbash\b/iu);
});
