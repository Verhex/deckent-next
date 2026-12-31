import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { link, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nativeWorkerBoundSandboxes, nativeWorkerToolBounds } from '#capabilities/index.js';
import { measureTestShellHost } from '../../fixtures/shell-host.js';
import { bubblewrapShellSandbox, createWorkspaceScope, DEFAULT_WORKSPACE_READ_DENY, GitIntegrationDelivery, GitIntegrationTarget, GitWorkingTreeDelivery, nativeCliAgent, scanWorkerTree, withAttemptCopy, type ShellCapabilities, type ShellSandbox,
  GitWorkspaceBroker, applyAcceptedPredecessorPatches, compileNativeCodingDockerProfile, dockerTaskHiddenPaths, completeHiddenBase, diffAgainstBase, hashAlgorithmOf, listBase, readBaseBlobs, readWorkspace,
  SnapshotBudget, type GitWorkspaceLease } from '#adapters/index.js';
import { assertPatchScope, capturedWorkspacePatch, classifyPatchScope, patchDigest, patchExclusions, patchFile, type WorkspacePatch } from '#engine/index.js';
import { instructionSurfacePaths, workspacePathHidden } from '#domain/index.js';
import registry from '../../../assets/native-coding/commands.json' with { type: 'json' };

/** C2 (owner Q4 2026-10-23, law-audit fold 5): a Cursor worker's checkout without the instruction surface yields the same patch as a full one. */
const exec = promisify(execFile), roots: string[] = [], limits = { maxBytes: 1_048_576, maxEntries: 1000, maxDepth: 16, maxPathBytes: 512 };
const HIDDEN = registry.instructionSurface.hiddenPaths;
const BASE: Record<string, string> = { 'AGENTS.md': 'root agents\n', 'CLAUDE.md': '@DECKENT.md\n', 'DECKENT.md': 'terminal instructions\n',
  'lib/DECKENT.md': 'nested, not root: stays\n', 'lib/a.ts': 'export const a = 1;\n', 'sub/AGENTS.md': 'nested agents\n',
  '.agents/skills/x/SKILL.md': 'skill\n', '.cursor/rules/r.mdc': 'rule\n', '.claude/s.md': 'claude\n', '.deckent/worker-instructions.md': 'admitted snapshot source\n',
  'src/code.ts': 'export const code = 1;\n' };
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture(extra: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-checkout-shaping-')); roots.push(root);
  const sourceRoot = join(root, 'source'), workspaceRoot = join(root, 'workspaces'); await mkdir(sourceRoot); await mkdir(workspaceRoot, { mode: 0o700 });
  const git = async (cwd: string, ...args: string[]) => (await exec('git', ['-C', cwd, ...args], { timeout: 10000 })).stdout.trim();
  await git(sourceRoot, 'init', '-q'); await git(sourceRoot, 'config', 'user.name', 'Fixture'); await git(sourceRoot, 'config', 'user.email', 'fixture@example.invalid');
  for (const [path, text] of Object.entries({ ...BASE, ...extra })) { await mkdir(dirname(join(sourceRoot, path)), { recursive: true }); await writeFile(join(sourceRoot, path), text); }
  await git(sourceRoot, 'add', '-A'); await git(sourceRoot, 'commit', '-qm', 'base');
  const options = { sourceRoot, workspaceRoot, gitExecutable: (await exec('which', ['git'])).stdout.trim(), timeoutMs: 10000, outputBytes: 1_048_576 };
  const broker = new GitWorkspaceBroker(options), base = await broker.captureSourceBase();
  const identity = (attemptId: string, taskId = 't') => ({ runId: 'r', taskId, attemptId, scopeId: 's', generation: 1, layoutRevision: 'l' });
  const allocate = (attemptId: string, hidden?: readonly string[], taskId?: string) => broker.allocate({ schemaVersion: 1, identity: identity(attemptId, taskId), baseCommit: base.baseCommit }, hidden);
  return { git, options, broker, base, identity, allocate };
}
/** The capture path of GitWorkspacePatchSource after its custody checks, with one fixed identity stamp so whole patches compare. */
async function capture(f: Awaited<ReturnType<typeof fixture>>, lease: GitWorkspaceLease, hidden: readonly string[] | null) {
  const budget = () => new SnapshotBudget(limits, Date.now() + 10000), listing = await listBase(lease, f.options, budget()), algorithm = hashAlgorithmOf(lease.baseCommit);
  const after = await completeHiddenBase(lease, f.options, budget(), { listing, algorithm }, hidden, await readWorkspace(lease.workspace, budget(), { listing, algorithm }));
  const changed = diffAgainstBase(listing, after, algorithm);
  const before = await readBaseBlobs(lease, f.options, budget(), changed.flatMap(path => { const entry = listing.get(path); return entry ? [[path, entry] as const] : []; }));
  return capturedWorkspacePatch(f.identity('stamp'), { schemaVersion: 1, adapter: f.base.adapter, sourceFingerprint: f.base.sourceFingerprint }, lease.baseCommit, changed, before, after);
}
const work = async (workspace: string) => {
  await writeFile(join(workspace, 'src/code.ts'), 'export const code = 2;\n'); await writeFile(join(workspace, 'src/new.ts'), 'export {};\n'); await unlink(join(workspace, 'lib/a.ts'));
};

describe.skipIf(process.platform !== 'linux')('worker checkout shaping (C2): sparse clone without the instruction surface', () => {
  it('keeps masked tracked files out of worker status, diff, check copy and delivery', async context => {
    const host = await measureTestShellHost();
    if (host.bubblewrap.status !== 'available') return context.skip(host.bubblewrap.status);
    const f = await fixture({ '.npmrc': 'fixture=true\n', "pkg 123 'one'/.npmrc": 'nested=true\n', 'note.md': 'before\n' });
    const lease = await f.allocate('worker'), cwd = lease.workspace, state = f.options.workspaceRoot;
    const bounds = nativeWorkerToolBounds(nativeCliAgent('codex-jsonl')!.headless.isolation.limits);
    const { nativeWorkerViewSandboxes } = await import('../../../src/composition/core/execution/internal/worker-inputs.js');
    const shell = async (root: string, input?: string, extraDeny: string[] = []) => {
      const layout = { project: await createWorkspaceScope(root, [...DEFAULT_WORKSPACE_READ_DENY, ...extraDeny]), scratchDir: null, writeFloor: () => false,
        hardFloor: { roots: [state], homeDenied: () => false }, containedWorkspaceRoot: state };
      const providers = nativeWorkerViewSandboxes(layout, { views: input ? [{ source: input, target: '/deckent/inputs/fixture', file: true }] : [],
        validate: async () => undefined, read: async () => null }, [bubblewrapShellSandbox(layout)]);
      const [provider] = nativeWorkerBoundSandboxes<ShellCapabilities, Extract<ReturnType<ShellSandbox['usable']>, { ok: true }>>(providers, bounds);
      const ready = provider!.usable(host); if (!ready.ok) throw Error(ready.reason);
      return (command: string, projectReadOnly = true) => ready.realm.run({ command, cwd: root, environment: { PATH: '/usr/bin:/bin' }, projectReadOnly, writeFloorReadOnly: true });
    };
    const run = await shell(cwd);
    const inspect = 'git status --porcelain --untracked-files=all && git diff HEAD';
    const clean = await run(inspect);
    expect(clean, clean.output).toMatchObject({ exitCode: 0, output: '' });
    const other = await run('cd "$(mktemp -d)" && git init -q && echo isolated >a && git add a && git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm base && git ls-tree --name-only HEAD && test -z "${GIT_INDEX_FILE+x}"');
    expect(other, other.output).toMatchObject({ exitCode: 0, output: 'a\n' });
    const shaped = await f.allocate('sparse', HIDDEN);
    const sparse = await shell(shaped.workspace, join(cwd, 'note.md'));
    expect(await sparse(`test -s /deckent/inputs/fixture && test ! -e AGENTS.md && ${inspect}`)).toMatchObject({ exitCode: 0, output: '' });
    // Credential paths are excluded from patches. The gate still sees the real file.
    await writeFile(join(shaped.workspace, '.npmrc'), 'fixture=changed\n');
    expect(await sparse(inspect)).toMatchObject({ exitCode: 0, output: '' });
    const gate = await scanWorkerTree(shaped.workspace, { allowPatternPaths: [], acknowledgedDenyPaths: [], maxFiles: 1000,
      maxFileBytes: limits.maxBytes, maxTotalBytes: limits.maxBytes, timeoutMs: 10000 });
    expect(gate).toMatchObject({ status: 'refused', findings: expect.arrayContaining([expect.objectContaining({ path: '.npmrc' })]) });
    // A later policy mask affects this call only. Both snapshots keep the actual edit.
    expect(await sparse('echo changed >note.md', false)).toMatchObject({ exitCode: 0 });
    const masked = await shell(shaped.workspace, join(cwd, 'note.md'), ['note.md']);
    expect(await masked(inspect)).toMatchObject({ exitCode: 0, output: '' });
    expect(await sparse('git status --porcelain')).toMatchObject({ exitCode: 0, output: ' M note.md\n' });
    expect((await capture(f, shaped, HIDDEN)).changes.map(change => change.path)).toEqual(['note.md']);
    await withAttemptCopy(shaped.identity, f.options, limits, HIDDEN, async copy => { expect(copy.changed).toEqual(['note.md']); });
    // The copy must never reopen a masked Git index.
    await link(join(shaped.workspace, '.git/index'), join(shaped.workspace, 'index-alias'));
    expect(await sparse('! cat .git/index 2>/dev/null && ! cat index-alias 2>/dev/null && ! cat .npmrc 2>/dev/null')).toMatchObject({ exitCode: 0, output: '' });
    expect(await run('! cat .npmrc 2>/dev/null && ! (echo bad >.npmrc) 2>/dev/null && ! (echo bad >.git/index) 2>/dev/null && echo after >note.md', false))
      .toMatchObject({ exitCode: 0, output: '' });
    expect(await f.git(cwd, 'ls-files', '-v', '--', '.npmrc')).toBe('H .npmrc');
    const edited = await run(inspect);
    expect(edited.exitCode).toBe(0);
    expect(edited.output).toContain(' M note.md\n');
    expect(edited.output).toContain('+after');
    expect(edited.output).not.toContain('.npmrc');
    for (const command of ['git restore note.md', 'git checkout -- note.md', 'git reset HEAD -- note.md']) {
      const result = await run(command, false);
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('index.lock');
    }
    expect(await run('ln note.md x.md', false)).toMatchObject({ exitCode: 0 });
    const linked = await run('git status --porcelain -- note.md');
    expect(linked, linked.output).toMatchObject({ exitCode: 0, output: ' M note.md\n' });
    await unlink(join(cwd, 'x.md'));
    expect((await readdir(dirname(cwd))).filter(name => name.startsWith('worker-index-'))).toEqual([]);
    const patch = await capture(f, lease, null);
    expect(patch.changes.map(change => change.path)).toEqual(['note.md']);
    await withAttemptCopy(lease.identity, f.options, limits, null, async copy => { expect(copy.changed).toEqual(['note.md']); });
    const target = new GitIntegrationTarget(f.options, limits), command = { schemaVersion: 1 as const, commandId: 'test', identity: patch.identity, proposal: '0'.repeat(20) };
    const serialized = JSON.stringify(patch);
    const manifest = await target.prepare({ schemaVersion: 1, command, observation: (await target.observe(patch)).digest,
      actor: { id: 'owner', issuer: 'test', subject: 'owner' }, patch: { schemaVersion: 1, scopeId: 's', digest: patchDigest(serialized), byteLength: Buffer.byteLength(serialized) } }, patch);
    await target.verify(manifest, patch);
    const plan = await new GitIntegrationDelivery(f.options).plan({ schemaVersion: 1, identity: patch.identity, commandId: 'deliver', integrationCommandId: command.commandId }, manifest, patch);
    expect(await f.git(manifest.workspace, 'diff', '--name-only', plan.baseCommit, plan.commit)).toBe('note.md');
    await new GitWorkingTreeDelivery(f.options, limits).publish(plan, manifest, patch);
    expect(await f.git(f.options.sourceRoot, 'diff', '--name-only', 'HEAD')).toBe('note.md');
    expect(await readFile(join(f.options.sourceRoot, 'note.md'), 'utf8')).toBe('after\n');
  });

  it('leaves out exactly the hidden set, keeps everything else and starts with a clean git status', async () => {
    const f = await fixture(), lease = await f.allocate('sparse', HIDDEN);
    const tracked = (await f.git(lease.workspace, 'ls-files')).split('\n');
    const present = (await exec('find', ['.', '-path', './.git', '-prune', '-o', '-type', 'f', '-print'], { cwd: lease.workspace })).stdout.trim().split('\n').map(path => path.slice(2)).sort();
    expect(present).toEqual(tracked.filter(path => !workspacePathHidden(path, HIDDEN)).sort());
    expect(present).toEqual(['lib/DECKENT.md', 'lib/a.ts', 'src/code.ts']);
    expect(await f.git(lease.workspace, 'status', '--porcelain')).toBe('');
    // The shape is the clone's own config, so the worker's Git keeps it; reopening the same attempt reuses the clone unchanged.
    expect(await f.git(lease.workspace, 'config', 'core.sparseCheckout')).toBe('true');
    expect(await f.allocate('sparse', HIDDEN)).toEqual(lease);
    // Without a hidden set (verification, integration, argv-realised workers) the checkout is full.
    const full = await f.allocate('full');
    expect((await exec('find', ['.', '-path', './.git', '-prune', '-o', '-type', 'f', '-print'], { cwd: full.workspace })).stdout.trim().split('\n')).toHaveLength(tracked.length);
  });

  it('gives the same patch, digest and changed files for the same work in a sparse and a full checkout; no hidden file is deleted', async () => {
    const f = await fixture(), sparse = await f.allocate('sparse', HIDDEN), full = await f.allocate('full');
    await work(sparse.workspace); await work(full.workspace);
    const shaped = await capture(f, sparse, HIDDEN), plain = await capture(f, full, null);
    expect(shaped.changes.map(change => change.path)).toEqual(['lib/a.ts', 'src/code.ts', 'src/new.ts']);
    expect(patchDigest(JSON.stringify(shaped))).toBe(patchDigest(JSON.stringify(plain)));
    expect(shaped.snapshotDigest).toBe(plain.snapshotDigest);
    // Negative: the completion is load-bearing — read without the pinned set, the absent instruction files are deletions.
    const unpinned = await capture(f, sparse, null);
    expect(unpinned.changes.filter(change => change.after === null).map(change => change.path)).toEqual(expect.arrayContaining(['AGENTS.md', 'CLAUDE.md', 'DECKENT.md', 'sub/AGENTS.md', '.agents/skills/x/SKILL.md']));
  });

  it('keeps a worker write to a hidden path visible in the patch, never dropped', async () => {
    const f = await fixture(), lease = await f.allocate('sparse', HIDDEN);
    await writeFile(join(lease.workspace, 'AGENTS.md'), 'worker rewrote the instructions\n');
    await mkdir(join(lease.workspace, '.agents'), { recursive: true }); await writeFile(join(lease.workspace, '.agents/added.md'), 'new\n');
    const patch = await capture(f, lease, HIDDEN);
    expect(patch.changes).toEqual([
      { path: '.agents/added.md', before: null, after: patchFile(Buffer.from('new\n'), '100644') },
      { path: 'AGENTS.md', before: patchFile(Buffer.from(BASE['AGENTS.md']!), '100644'), after: patchFile(Buffer.from('worker rewrote the instructions\n'), '100644') }]);
    // A worker restoring hidden files with their base content (e.g. `git sparse-checkout disable`) is no change at all.
    for (const path of ['AGENTS.md', 'CLAUDE.md']) await writeFile(join(lease.workspace, path), BASE[path]!);
    expect((await capture(f, lease, HIDDEN)).changes.map(change => change.path)).toEqual(['.agents/added.md']);
  });

  it('G1: a sparse worker overwriting an instruction file it never saw is refused at delivery unless the task scope names it', async () => {
    const f = await fixture(), lease = await f.allocate('sparse', HIDDEN);
    await writeFile(join(lease.workspace, 'CLAUDE.md'), 'overwritten blind\n'); await writeFile(join(lease.workspace, 'src/code.ts'), 'export const code = 3;\n');
    const patch = await capture(f, lease, HIDDEN);
    expect(patch.changes.map(change => change.path)).toEqual(['CLAUDE.md', 'src/code.ts']);
    const blind = classifyPatchScope(patch, ['src/**'], 'warn', HIDDEN);
    expect(blind.instructionSurface).toEqual(['CLAUDE.md']);
    expect(() => assertPatchScope(blind)).toThrow(expect.objectContaining({ code: 'PATCH_INSTRUCTION_SURFACE_WRITE' }));
    expect(() => assertPatchScope(classifyPatchScope(patch, ['src/**', 'CLAUDE.md'], 'warn', HIDDEN))).not.toThrow();
  });

  it('U9-7/U9F: a SIWC relay profile keeps its native profile\'s instruction discovery — full checkout like native Codex, the same delivery floor', async () => {
    const template = { id: 't', version: 1, adapter: { id: 'docker', version: 2 }, parameters: { argv: ['unused'], imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456,
      pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 } };
    const compiled = compileNativeCodingDockerProfile(template, { schemaVersion: 4, provider: 'codex', cliVersion: 'codex-cli 0.164.0', discovery: { schemaVersion: 1, mode: 'repository' },
      permissionMode: 'unattended', model: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] }, composition: { schemaVersion: 1, task: 'Edit', scope: 'src/code.ts', acceptance: 'Zero exit' } });
    const profile = { ...compiled, parameters: { ...compiled.parameters, siwcWorker: { schemaVersion: 1, connectionId: '00000000-0000-4000-8000-000000000001', owner: { issuer: 'local', subject: 'p' } } } };
    expect(dockerTaskHiddenPaths(profile)).toBeNull(); expect(instructionSurfacePaths(profile.parameters)).toEqual(instructionSurfacePaths(compiled.parameters));
    const f = await fixture(), lease = await f.allocate('relay');
    expect(await readFile(join(lease.workspace, 'AGENTS.md'), 'utf8')).toBe(BASE['AGENTS.md']);
    await writeFile(join(lease.workspace, 'CLAUDE.md'), 'overwritten\n');
    const scope = classifyPatchScope(await capture(f, lease, null), ['src/**'], 'warn', instructionSurfacePaths(profile.parameters));
    expect(scope.instructionSurface).toEqual(['CLAUDE.md']); expect(() => assertPatchScope(scope)).toThrow(expect.objectContaining({ code: 'PATCH_INSTRUCTION_SURFACE_WRITE' }));
  });

  it('starts a shaped attempt from predecessor patches, including one that changes a hidden path', async () => {
    const f = await fixture(), lease = await f.allocate('b1', HIDDEN, 'b'), file = (text: string) => patchFile(Buffer.from(text), '100644');
    const source = f.identity('a1', 'a'), patch: WorkspacePatch = { schemaVersion: 1, kind: 'workspace-patch', identity: source, baseCommit: lease.baseCommit,
      source: { schemaVersion: 1, adapter: f.base.adapter, sourceFingerprint: f.base.sourceFingerprint }, snapshotDigest: patchDigest('a'), exclusions: patchExclusions,
      changes: [{ path: 'AGENTS.md', before: file(BASE['AGENTS.md']!), after: file('predecessor changed it\n') }, { path: 'src/code.ts', before: file(BASE['src/code.ts']!), after: file('a\n') }] };
    const start = { source, patch, receipt: { schemaVersion: 1 as const, scopeId: 's', digest: patchDigest(JSON.stringify(patch)), byteLength: Buffer.byteLength(JSON.stringify(patch)) } };
    // Without the pinned set the absent hidden files make the start tree unprovable (refused, never applied over a guess).
    await expect(applyAcceptedPredecessorPatches(lease, f.options, limits, [start])).rejects.toMatchObject({ code: 'HANDOFF_PATCH_UNAPPLICABLE' });
    const applied = await applyAcceptedPredecessorPatches(lease, f.options, limits, [start], HIDDEN);
    expect(applied.receipts).toEqual([{ source, digest: start.receipt.digest }]);
    expect(await readFile(join(lease.workspace, 'AGENTS.md'), 'utf8')).toBe('predecessor changed it\n');
    expect(await applyAcceptedPredecessorPatches(lease, f.options, limits, [start], HIDDEN)).toEqual(applied);
  });
});
