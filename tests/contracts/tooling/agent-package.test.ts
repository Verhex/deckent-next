import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keygen, openSigner, privateKeyPath, releaseAgentPackage, shipsAgentAsset } from '../../../scripts/agent-package.mjs';
import { signedFirstAgents } from '../../fixtures/first-agents.js';

const roots: string[] = [], SOURCES = 'assets/agent-catalog/first-agents', RECORD = 'src/engine/core/hub-client/internal/first-agents.json', BUNDLE = 'assets/agent-catalog/first-agents.bundle.json';
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const temporary = async () => { const root = await mkdtemp(join(tmpdir(), 'dn-agent-package-')); roots.push(root); return root; };

describe('the private key', () => {
  it('goes only to a new 0600 file, and the answer carries public facts only', async () => {
    const path = join(await temporary(), 'publisher.pem'), made = await keygen(path) as object, text = await readFile(path, 'utf8');
    expect(Object.keys(made)).toEqual(['keyFile', 'publicKey', 'keyId']); expect(JSON.stringify(made)).not.toContain(text.split('\n')[1]);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(keygen(path)).rejects.toThrow('the file exists'); expect(await readFile(path, 'utf8')).toBe(text);
  });
  it('never goes into a Git work tree: this one, another one, or one behind a link', async () => {
    const root = await temporary(), other = join(root, 'other'); await mkdir(join(other, 'deep'), { recursive: true }); await writeFile(join(other, '.git'), 'gitdir: elsewhere');
    for (const path of ['publisher.pem', 'assets/publisher.pem', join(other, 'deep/publisher.pem')]) { await expect(keygen(path)).rejects.toThrow('inside a Git work tree'); expect(existsSync(path)).toBe(false); }
    if (process.platform === 'win32') return;
    await symlink(process.cwd(), join(root, 'link')); expect(() => privateKeyPath(join(root, 'link/publisher.pem'))).toThrow('inside a Git work tree');
  });
  it.skipIf(process.platform === 'win32')('is not used while others can read it', async () => {
    const path = join(await temporary(), 'publisher.pem'), { keyId } = await keygen(path); expect((await openSigner(path)).keyId).toBe(keyId);
    await chmod(path, 0o644); await expect(openSigner(path)).rejects.toThrow('readable by others');
  });
});

describe('the release gate', () => {
  const release = async () => {
    const root = await temporary(), signed = await signedFirstAgents(), put = async (path: string, data: string | Uint8Array) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), data); };
    await cp(SOURCES, join(root, SOURCES), { recursive: true }); await put(RECORD, JSON.stringify(signed.product)); await put(BUNDLE, signed.bytes);
    return { root, signed, put };
  };
  it('without a publisher key nothing ships and the reason is said; this is what this repository does today', async () => {
    const gate = await releaseAgentPackage(); expect(gate).toEqual({ shipped: false, reason: expect.stringContaining('no publisher key') });
    expect(['assets', 'assets/model-catalog', 'assets/agent-catalog', BUNDLE, `${SOURCES}/source.json`].map(path => shipsAgentAsset(path, gate))).toEqual([true, true, false, false, false]);
  });
  it('a package the recorded key signed ships, without its unsigned sources', async () => {
    const f = await release(), gate = await releaseAgentPackage(f.root); expect(gate).toMatchObject({ shipped: true, version: '1.0.0', manifestDigest: f.signed.product.manifestDigest, keyId: f.signed.keyId });
    expect([BUNDLE, SOURCES].map(path => shipsAgentAsset(path, gate))).toEqual([true, false]);
  });
  it('a missing package, another key\'s package or sources changed after signing stop the release', async () => {
    const missing = await release(); await rm(join(missing.root, BUNDLE)); await expect(releaseAgentPackage(missing.root)).rejects.toThrow('is missing');
    const wrong = await release(); await wrong.put(BUNDLE, (await signedFirstAgents()).bytes); await expect(releaseAgentPackage(wrong.root)).rejects.toThrow('does not match the product record');
    const stale = await release(), skill = `${SOURCES}/skills/bounded-work/SKILL.md`; await stale.put(skill, `${await readFile(skill, 'utf8')}\nOne more rule.\n`);
    await expect(releaseAgentPackage(stale.root)).rejects.toThrow('changed after signing');
  });
});
it('the sources name no model, provider, tool or permission', async () => {
  const source = JSON.parse(await readFile(`${SOURCES}/source.json`, 'utf8')) as { skills: string[]; agents: object[] };
  for (const agent of source.agents) expect(Object.keys(agent).sort()).toEqual(['agentId', 'name', 'persona', 'skills', 'workClassHints']);
  for (const text of [JSON.stringify(source.agents), ...await Promise.all(source.skills.map(name => readFile(`${SOURCES}/skills/${name}/SKILL.md`, 'utf8')))]) expect(text).not.toMatch(/claude|gpt|codex|openai|anthropic|gemini|allowed-tools|\bbash\b/iu);
});
