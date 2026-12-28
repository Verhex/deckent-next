import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeBuildIdentity } from '../../../scripts/build-identity.mjs';
import { hashSourceTree, matchRuntimeBuild, readBuildIdentity } from '../../../src/platform/core/host/index.js';

vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), readFileSync: vi.fn() }));
const identity = { schemaVersion: 1, sourceTreeSha256: 'a'.repeat(64), sourceCommit: 'b'.repeat(40), sourceDirty: false };
beforeEach(() => { vi.mocked(readFileSync).mockReset(); });

describe('build identity optional source repository provenance', () => {
  it.each([undefined, 'declared', 'derived'])('returns sourceCommonDir with optional provenance origin %s', sourceCommonDirOrigin => {
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ ...identity, sourceCommonDir: '/source/repo/.git', sourceCommonDirOrigin }));
    expect(readBuildIdentity()).toEqual({ sourceTreeSha256: identity.sourceTreeSha256, sourceCommit: identity.sourceCommit,
      sourceDirty: false, sourceCommonDir: '/source/repo/.git' });
  });
  it.each([undefined, null, '', 42, {}])('keeps old identities valid without a usable sourceCommonDir (%j)', sourceCommonDir => {
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ ...identity, sourceCommonDir }));
    expect(readBuildIdentity()).toEqual({ sourceTreeSha256: identity.sourceTreeSha256, sourceCommit: identity.sourceCommit, sourceDirty: false });
  });
  it.each(['{bad json', JSON.stringify({ ...identity, schemaVersion: 2 })])('rejects malformed identities without throwing', content => {
    vi.mocked(readFileSync).mockReturnValue(content);
    expect(readBuildIdentity()).toBeNull();
  });
  it('returns null when identity cannot be read', () => {
    vi.mocked(readFileSync).mockImplementation(() => { throw new Error('EACCES'); });
    expect(readBuildIdentity()).toBeNull();
  });
  it('two programs are the same build only when both name it; two missing names prove nothing', () => {
    const own = { sourceTreeSha256: 'a'.repeat(64) }, other = { sourceTreeSha256: 'b'.repeat(64) };
    expect([matchRuntimeBuild(own, own), matchRuntimeBuild(own, other), matchRuntimeBuild(own, undefined), matchRuntimeBuild(null, own)]).toEqual(['same', 'other', 'unknown', 'unknown']);
    expect([matchRuntimeBuild(null, null), matchRuntimeBuild(null, undefined)]).toEqual(['unknown', 'unknown']);
  });
  it('a source tree is named as the build names it, and any changed file gives another name', async () => {
    vi.mocked(readFileSync).mockImplementation((await vi.importActual<typeof import('node:fs')>('node:fs')).readFileSync);
    const root = mkdtempSync(join(tmpdir(), 'dk-source-')), src = join(root, 'src'), files = [join(src, 'unit', 'b.ts'), join(src, 'a.ts')];
    try {
      for (const folder of ['unit', 'build']) mkdirSync(join(src, folder), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{}'); writeFileSync(join(src, 'build', 'out.o'), 'left out'); for (const file of files) writeFileSync(file, 'one');
      const before = hashSourceTree(src); expect(before).toBe(writeBuildIdentity(root, files, root).sourceTreeSha256);
      writeFileSync(files[0]!, 'two'); expect(hashSourceTree(src)).not.toBe(before);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
