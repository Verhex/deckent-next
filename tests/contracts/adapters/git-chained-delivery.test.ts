import { rollbackAudit } from '../support/rollback-audit.js';
import { terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { deliverTask } from '#surfaces/core/cli-task/index.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';
import { unpermittedAsk } from '../support/delivery-ask.js';
import { homeEnv } from '../support/host-platform.js';
import { DatabaseSync } from 'node:sqlite';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { EMPTY_KNOWN_SECRETS } from '#platform/index.js';
import { SqliteTargetQueue } from '#adapters/core/target-queue-store/index.js';
import { migrateLedger } from '#adapters/core/sqlite-ledger/index.js';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, lstat, symlink, readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitWorkingTreeDelivery, captureWorkingTreeBase, workerTreeDenied, GitQueueTarget, gitQueueCandidateSource, GitIntegrationTarget, GitIntegrationDelivery, GitIntegrationAdoption, GitWorkspaceBroker, GitRunWorkspaceProvider, LocalOsSessionAuthority,
  applyAcceptedPredecessorPatches, cardReadGit, resolveGitWorkTarget, listBase, readBaseBlobs, readWorkspace, diffAgainstBase, hashAlgorithmOf, type GitWorkspaceOptions } from '#adapters/index.js';
import { WorkspaceIntegrationApplication, classifyPatchScope, assertPatchScope, integrationManifestSchema, patchDigest, patchFile, patchExclusions, workspacePatchSchema, capturedWorkspacePatch, WorkspaceAdoptionApplication,
  WorkingTreeRollbackApplication, WorkspaceDeliveryApplication, assertIntegrationBase, carriedParts, patchAfterStarts, patchStartsOf, permitPatchStarts, undoneByDelivered, type PatchStartAccess, handoffEventCommandId, workspacePatchChangeFacts, SnapshotBudget, type WorkspacePatch, type IntegrationDeliveryRecord, type IntegrationAdoptionRecord,
  type IntegrationAdoptionStore, type IntegrationDeliveryStore } from '#engine/index.js';
import { reattemptEligibility, reattemptGraph, createWorkspaceQueuePreparation, createWorkspaceQueueEffects, prepareTargetBatch, TargetBatchExecutor,
  targetQueueKey, resolveExecutionRegistry, TargetQueueApplication, TargetQueueDriver, WorkspaceIntegrationInspection, WorkspacePatchApplication,
  type IntegrationRecord, type RunAdmission, type RunWorkspaceCustody } from '#engine/index.js';
import { taskGraphSchema, queueServiceActor, targetQueueRequestSchema, type RunSnapshot, type TargetQueueRecord } from '#domain/index.js';

const exec = promisify(execFile), roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const limits = { maxBytes: 65536, maxEntries: 1000, maxDepth: 32, maxPathBytes: 1024 };
const confirmation = { async assertAvailable() {}, async confirm() { return async () => {}; } };
const actor = { id: 'owner', issuer: 'test', subject: 'owner' };
const identity = (taskId: string) => ({ scopeId: 's', runId: 'chain', taskId, attemptId: taskId + '1', layoutRevision: 'l', generation: 1 });
const receiptOf = (p: WorkspacePatch) => ({ schemaVersion: 1 as const, scopeId: 's', digest: patchDigest(JSON.stringify(p)), byteLength: Buffer.byteLength(JSON.stringify(p)) });

/** Real Git end to end: the predecessor is prepared, delivered and adopted through the product applications; the dependent starts from the
 * predecessor's accepted patch through the product handoff start and is captured through the same snapshot functions as the worker patch source. */
type Contents = Readonly<Record<string, readonly [before: string | null, after: string | null, mode?: '100644' | '100755']>>;
const CHAIN = { tasks: [{ id: 'p', dependencies: [] }, { id: 'd', dependencies: [{ taskId: 'p', startFrom: 'accepted-patch' }] }] } as unknown as RunSnapshot['graph'];
async function chain(/** The dependent's job has a permit: its accepted starts may arrive before it. */ permit = false, first: Contents = { 'a.txt': ['a base\n', 'a pred\n'] }, mode?: 'queue' | 'files' | 'direct' | 'no-receipt') {
  const root = await mkdtemp(join(tmpdir(), 'deckent-chained-delivery-')); roots.push(root);
  const sourceRoot = join(root, 'source'), workspaceRoot = join(root, 'workspaces'), startRoot = join(root, 'starts');
  for (const path of [sourceRoot, workspaceRoot, startRoot]) await mkdir(path, { mode: 0o700 });
  const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', sourceRoot, ...args])).stdout.trim();
  await git('init', '-q'); await git('config', 'user.email', 'test@example.invalid'); await git('config', 'user.name', 'Test');
  await writeFile(join(sourceRoot, 'a.txt'), 'a base\n'); await writeFile(join(sourceRoot, 'b.txt'), 'b base\n');
  await git('add', '.'); await git('-c', 'gc.auto=0', 'commit', '-qm', 'base');
  const base = await git('rev-parse', 'HEAD'), targetRef = 'refs/heads/adopted';
  await git('branch', 'adopted', base);
  const options: GitWorkspaceOptions = { sourceRoot, workspaceRoot, gitExecutable: '/usr/bin/git', timeoutMs: 10000, outputBytes: 65536,
    ...(mode === 'files' ? { workingTree: true } : mode === 'direct' ? {} : { baseRef: targetRef }) };
  // The product's own reader of a part's starts: the ledger rows are scripted, the patches and their digests are the real ones.
  const patches = new Map<string, WorkspacePatch>();
  const delivered: IntegrationDeliveryRecord['intent'][] = [], adopted = new Map<string, IntegrationAdoptionRecord>();
  const graph = { tasks: [...CHAIN.tasks, { id: 'last', dependencies: [{ taskId: 'd', startFrom: 'accepted-patch' }] }] };
  const ledger = { deliveredIntents: () => delivered, async loadAdoption(_scope: string, id: string) { return adopted.get(id) ?? null; }, async loadRun() { return { proposal: permit ? { permit: {} } : null, graph, bindings: ['p', 'd', 'last'].map(id => ({ identity: identity(id), observedKind: 'exited' })), progress: ['p', 'd'].map(taskId => ({ taskId, phase: 'accepted' })) } as unknown as RunSnapshot; },
    async loadBoundDispatch({ taskId }: { taskId: string }) { return { patch: receiptOf(patches.get(taskId)!) }; },
    async receipt(_scope: string, id: string) {
      const task = id === handoffEventCommandId(identity('last')) ? 'last' : 'd', from = task === 'last' ? patches.get('d')! : predecessor;
      return mode !== 'no-receipt' && id === handoffEventCommandId(identity(task)) ? { snapshot: { identity: identity(task) }, command: JSON.stringify({ schemaVersion: 1, identity: identity(task), events: [{ kind: 'workspace-started-from-patch', source: from.identity, digest: receiptOf(from).digest }] }) } as never : null; } };
  const artifacts = { async read(_scope: string, { digest }: { digest: string }) { return Buffer.from(JSON.stringify([...patches.values()].find(patch => receiptOf(patch).digest === digest))); } } as never;
  const starts = permitPatchStarts(ledger as never, artifacts, limits.maxBytes, 'service');
  const files = mode === 'files' ? new GitWorkingTreeDelivery(options, limits, starts) : null;
  const captured = files && await captureWorkingTreeBase(options, identity('p'), limits, workerTreeDenied);
  const target = new GitIntegrationTarget(options, limits, undefined, starts, mode === 'queue' ? mode : undefined,
    mode === 'direct' || files ? { targets: [targetRef], store: ledger } : undefined), delivery = new GitIntegrationDelivery(options), adoption = new GitIntegrationAdoption(options);
  const startOptions: GitWorkspaceOptions = { ...captured?.options ?? options, workspaceRoot: startRoot };
  const sourceBase = await new GitWorkspaceBroker(startOptions).captureSourceBase(base);
  const source = { schemaVersion: 1 as const, adapter: sourceBase.adapter, sourceFingerprint: sourceBase.sourceFingerprint };
  const file = (text: string | null, mode: '100644' | '100755' = '100644') => text === null ? null : patchFile(Buffer.from(text), mode);
  const predecessor = workspacePatchSchema.parse({ schemaVersion: 1, kind: 'workspace-patch', identity: identity('p'), source, baseCommit: base,
    snapshotDigest: patchDigest('p'), exclusions: patchExclusions, changes: Object.entries(first).map(([path, [before, after, mode]]) => ({ path, before: file(before), after: file(after, mode) })) });
  patches.set('p', predecessor);
  /** What the predecessor's card would say after these deliveries, in this order. */
  const undoneAs = (access: PatchStartAccess, ...delivered: string[]) => undoneByDelivered({ ...ledger, deliveredAttempts: () => delivered.map(identity) } as never, artifacts, limits.maxBytes, identity('p'), access), undone = (...delivered: string[]) => undoneAs('service', ...delivered);
  const shown: { files: readonly string[]; added: number; removed: number }[] = [];
  const candidate = async (p: WorkspacePatch, commandId = 'candidate-' + p.identity.taskId) => {
    const receipt = receiptOf(p), command = { schemaVersion: 1 as const, commandId, identity: p.identity, proposal: '0'.repeat(20) };
    const manifest = integrationManifestSchema.parse(await target.prepare({ schemaVersion: 1, command, patch: receipt, observation: (await target.observe(p)).digest, actor }, p));
    await target.verify(manifest, p); return { receipt, command, manifest };
  };
  const deliver = async (p: WorkspacePatch, reviewed = false, oldPartial = false, meanwhile?: () => Promise<unknown>, replay?: (send: () => Promise<unknown>) => void) => {
    const { receipt, command, manifest } = await candidate(p);
    let record: IntegrationDeliveryRecord | null = null;
    const store: IntegrationDeliveryStore = { async loadRun() {
      if (reviewed) return { revision: 2, bindings: [{ identity: p.identity }], graph: {
        criterionDefinitions: [{ id: 'check', evaluator: { id: 'independent-review' }, parameters: { maxCorrections: 1 } }],
        tasks: [{ id: 'd', dependencies: [], acceptanceCriteria: ['exit'], workInput: {} }, { id: 'r', dependencies: ['d'], acceptanceCriteria: ['check'] }] },
        progress: [{ taskId: 'd', phase: 'accepted' }, { taskId: 'r', phase: 'accepted' }] } as unknown as RunSnapshot;
      return { revision: 1, graph: { criterionDefinitions: [], tasks: [{ id: p.identity.taskId, acceptanceCriteria: ['exit'] }] }, progress: [{ taskId: p.identity.taskId, phase: 'accepted' }] } as RunSnapshot; },
      async loadDelivery() { return record; }, async claimDelivery(intent) { return record = { intent, delivered: false }; }, async finishDelivery(intent) { return record = { intent, delivered: true }; } };
    const clock = { sample: () => ({ wallMs: 1000, monotonicMs: 1 }) }, sessions = await LocalOsSessionAuthority.create(['s'], 10000, clock);
    const app = new WorkspaceDeliveryApplication({ async preview() { return { patch: p, receipt, scope: { status: 'unscoped' } }; }, assertScope() {}, async scope() { return { status: 'unscoped' }; } } as never,
      { async inspect() { return { manifest, receipt }; } } as never, target, files ?? delivery, store, sessions, { async authorizeIdentity() {} }, clock, { ...confirmation, async confirm(view) { shown.push(view as never); await meanwhile?.(); return async () => {}; } });
    const request = { schemaVersion: 1 as const, identity: p.identity, commandId: 'delivery-' + p.identity.taskId, integrationCommandId: command.commandId };
    if (oldPartial) {
      const plan = await delivery.plan(request, manifest, p);
      record = { intent: { schemaVersion: 1, command: request, manifest: receipt, patch: receipt, plan, actor: (await sessions.verifySession(undefined)).session.principalRef }, delivered: false };
      await expect(files!.publish(plan, manifest, p)).rejects.toMatchObject({ code: 'PATCH_WORKING_TREE_PARTIAL' });
      expect(await files!.remaining(plan, (await target.observe(p)).effective!.patch)).toBe(true);
    }
    const send = () => app.deliver(request);
    replay?.(send); await send(); delivered.push(record!.intent);
    return record!;
  };
  const adopt = async (record: IntegrationDeliveryRecord, /** After the answer, before the branch moves. */ meanwhile?: () => Promise<unknown>) => {
    const id = record.intent.command.identity, observation = await adoption.observe(targetRef);
    let held: IntegrationAdoptionRecord | null = null;
    const store: IntegrationAdoptionStore = { async findDelivery() { return record; }, async loadAdoption() { return held; },
      async loadRun() { return { graph: { criterionDefinitions: [], tasks: [{ id: id.taskId, acceptanceCriteria: ['exit'] }] }, revision: 1, progress: [{ taskId: id.taskId, phase: 'accepted' }], bindings: [{ identity: id }] } as RunSnapshot; },
      async loadRunWorkspaceCustody() { return null; },
      async claimAdoption(intent, observed) { return held = { intent, sequence: (observation.fence?.sequence ?? 0) + 1, settled: false, repository: observed.repository }; },
      async finishAdoption(intent) { held = { ...held!, intent, settled: true }; adopted.set(intent.command.commandId, held); return held; } } as IntegrationAdoptionStore;
    const clock = { sample: () => ({ wallMs: 1000, monotonicMs: 1 }) }, sessions = await LocalOsSessionAuthority.create(['s'], 10000, clock);
    const app = new WorkspaceAdoptionApplication(store, delivery, adoption, [targetRef], async ref => { expect(ref).toBe(targetRef); }, sessions, { async authorizeIdentity() {} }, clock,
      { requirement: null, criterionWithin: () => false, async authorizeRun() {}, registry: null, source: new GitRunWorkspaceProvider(new GitWorkspaceBroker(options)) }, { ...confirmation, async confirm() { await meanwhile?.(); return async () => {}; } });
    return app.adopt({ schemaVersion: 2, commandId: 'adopt-' + id.taskId, identity: id, deliveryCommandId: record.intent.command.commandId, targetRef });
  };
  /** The dependent's worker: starts from the accepted predecessor patch, edits, and the patch is captured against the Run's original base. */
  const dependent = async (edit: Record<string, string | null>, mode?: number, start = predecessor) => {
    const task = start === predecessor ? 'd' : 'last';
    const broker = new GitWorkspaceBroker(startOptions), lease = await broker.allocate({ schemaVersion: 1, identity: identity(task), baseCommit: base });
    await applyAcceptedPredecessorPatches(lease, startOptions, limits, [{ source: start.identity, receipt: receiptOf(start), patch: start }]);
    for (const [path, text] of Object.entries(edit)) { if (text === null) await rm(join(lease.workspace, path)); else { await writeFile(join(lease.workspace, path), text); if (mode) await chmod(join(lease.workspace, path), mode); } }
    const budget = () => new SnapshotBudget(limits, Date.now() + 10000), listing = await listBase(lease, startOptions, budget()), algorithm = hashAlgorithmOf(base);
    const after = await readWorkspace(lease.workspace, budget(), { listing, algorithm }), changed = diffAgainstBase(listing, after, algorithm);
    const before = await readBaseBlobs(lease, startOptions, budget(), changed.flatMap(path => { const entry = listing.get(path); return entry ? [[path, entry] as const] : []; }));
    const patch = capturedWorkspacePatch(identity(task), source, base, changed, before, after); patches.set(task, patch); return patch;
  };
  /** The re-attempt's worker (D1a): a NEW Attempt of the same Task in a fresh workspace at the target's current version, no predecessor patch. */
  const rerun = async (at: string, edit: Record<string, string>, id = { ...identity('d'), runId: 'queue-reattempt', attemptId: 'r1' }) => {
    const broker = new GitWorkspaceBroker(startOptions), lease = await broker.allocate({ schemaVersion: 1, identity: id, baseCommit: at });
    for (const [path, text] of Object.entries(edit)) await writeFile(join(lease.workspace, path), text);
    const current = await new GitWorkspaceBroker(startOptions).captureSourceBase(at), currentSource = { schemaVersion: 1 as const, adapter: current.adapter, sourceFingerprint: current.sourceFingerprint };
    const budget = () => new SnapshotBudget(limits, Date.now() + 10000), listing = await listBase(lease, startOptions, budget()), algorithm = hashAlgorithmOf(at);
    const after = await readWorkspace(lease.workspace, budget(), { listing, algorithm }), changed = diffAgainstBase(listing, after, algorithm);
    const before = await readBaseBlobs(lease, startOptions, budget(), changed.flatMap(path => { const entry = listing.get(path); return entry ? [[path, entry] as const] : []; }));
    return capturedWorkspacePatch(id, currentSource, at, changed, before, after);
  };
  return { options, ledger, graph, artifacts, files, undone, undoneAs, git, base, targetRef, sourceRoot, target, predecessor, shown, candidate, deliver, adopt, dependent, rerun, raw: (args: string[]) => exec('/usr/bin/git', ['-C', sourceRoot, ...args]).then(out => out.stdout) };
}

async function interruptWriter(options: GitWorkspaceOptions, plan: IntegrationDeliveryRecord['intent']['plan'], manifest: object, patch: WorkspacePatch) {
  const input = join(options.workspaceRoot, 'write.json');
  await writeFile(input, JSON.stringify({ options, limits, plan, manifest, patch }));
  const child = spawnSync(process.execPath, ['tests/fixtures/working-tree-interrupt.mjs', input], { timeout: 10000, encoding: 'utf8' });
  expect(child.signal, child.stderr).toBe('SIGKILL');
}

async function rollback(f: Awaited<ReturnType<typeof chain>>, d: WorkspacePatch, record: IntegrationDeliveryRecord, paths: string[]) {
  const clock = { sample: () => ({ wallMs: 1000, monotonicMs: 1 }) }, sessions = await LocalOsSessionAuthority.create(['s'], 10000, clock);
  const cards: string[][] = [];
  const undo = new WorkingTreeRollbackApplication({ async preview() { return { patch: d, receipt: record.intent.patch }; } } as never,
    f.files!, { async findDelivery() { return record; }, async loadRun() { return { revision: 2, graph: { tasks: [{ id: 'd', acceptanceCriteria: ['exit'] }] },
      progress: [{ taskId: 'd', phase: 'accepted' }] } as RunSnapshot; } }, sessions,
    { async authorizeIdentity() {} }, clock, { ...confirmation, async confirm(view) { cards.push([...view.files]); return async () => {}; } }, rollbackAudit());
  await expect(undo.rollback({ schemaVersion: 1, commandId: 'undo', identity: d.identity, deliveryCommandId: record.intent.command.commandId }))
    .resolves.toMatchObject({ paths });
  expect(cards).toEqual([paths]);
}

describe.skipIf(process.platform !== 'linux')('project delivery after a proven start', () => {
  it('names the exact start on the dependent card and keeps warnings and enforcement for other writes', async () => {
    const card = async (edit: Record<string, string>, locale: 'en' | 'tr') => {
      const f = await chain(false, undefined, 'files'), patch = await f.dependent(edit), { identity } = patch;
      const scope = classifyPatchScope(patch, ['b.txt'], 'warn', []);
      const preview = async () => ({ patch, receipt: receiptOf(patch), scope });
      f.graph.tasks[0] = { ...f.graph.tasks[0], workInput: { scope: { paths: ['a.txt'] } } } as never;
      const starts = permitPatchStarts(f.ledger as never, f.artifacts, limits.maxBytes, async () => {});
      const target = new GitIntegrationTarget(f.options, limits, undefined, starts, undefined, { targets: [], store: f.ledger });
      const app = new WorkspaceIntegrationApplication({ preview, scope: async () => scope } as never, target, {} as never, {} as never, {} as never, limits.maxBytes);
      const checked = await app.check(identity);
      expect(() => assertPatchScope({ ...checked.scope, mode: 'enforce' })).toThrow('PATCH_SCOPE_VIOLATION');
      const summary = deliverySummaryFixture({ subject: identity, risk: { ...deliverySummaryFixture().risk, flags: ['out-of-scope'] },
        change: { state: 'available', adapter: 'workspace-patch', files: patch.changes.length, added: 2, removed: 2, topPaths: [], topPathsOmitted: 2,
          scope: 'out-of-scope', outOfScope: ['a.txt'], outOfScopeCount: 1 } });
      const port = terminalDeliveryPort(f.sourceRoot, { askDelivery: unpermittedAsk,
        inspectInventory: async () => ({ page: { entries: [{ identity }], nextAfter: null } }), previewWorkspacePatch: preview,
        checkWorkspaceIntegration: async () => checked, describeDeliverySummaries: async () => [summary],
        prepareWorkspaceIntegration: async () => { throw new Error('no approval'); }, renderUnifiedDiff: () => '',
        interactiveDelivery: () => ({ async assertAvailable() {} }) } as never, { env: homeEnv(f.options.workspaceRoot) })!;
      let text = '';
      await deliverTask(port, { ...identity, key: 'd', title: 'B' }, { locale, print() {}, async ask(view) { text = view.body?.join('\n') ?? ''; return null; } });
      return text;
    };
    const inherited = await card({ 'b.txt': 'B' }, 'en');
    expect.soft(inherited).toContain('From task p · a.txt');
    expect.soft(inherited).not.toContain('outside');
    const mixed = await card({ 'b.txt': 'B', 'other.txt': 'outside' }, 'tr');
    expect.soft(mixed).toContain('p görevinden geldi · a.txt');
    expect.soft(mixed).toContain('kapsam dışında 1 değişen yol: other.txt');
    const edited = await card({ 'a.txt': 'changed by B' }, 'en');
    expect(edited).toContain("outside the task's declared scope: a.txt");
    expect(edited).not.toContain('From task');
  });
  it('R2b: the proposal binds a mode-only change of base before candidate preparation', async () => {
    const f = await chain(false, { 'a.txt': ['a base\n', 'a base\n', '100755'] }, 'files');
    const d = await f.dependent({ 'a.txt': 'B\n' });
    await f.deliver(f.predecessor);
    const observed = await f.target.observe(d);
    await chmod(join(f.sourceRoot, 'a.txt'), 0o644);
    const command = { schemaVersion: 1 as const, commandId: 'stale', identity: d.identity, proposal: '0'.repeat(20) };
    await expect(f.target.prepare({ schemaVersion: 1, command, patch: receiptOf(d), observation: observed.digest, actor }, d))
      .rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])('R2b: same file (review %s, commit %s) and rollback to A', async (reviewed, commit) => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'a.txt': 'B\n' });
    await f.deliver(f.predecessor);
    if (commit) await f.git('commit', '-qam', 'land A');
    const record = await f.deliver(d, reviewed);
    expect(f.shown.at(-1)).toMatchObject({ files: ['a.txt'], changes: [{ before: patchDigest('a pred\n'), after: patchDigest('B\n') }] });
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('B\n');
    await rollback(f, d, record, ['a.txt']);
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('a pred\n');
  });

  it('R2b: C uses B on the same path, even when the graph lists the nearest start first', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'a.txt': 'B\n' });
    const last = await f.dependent({ 'a.txt': 'C\n' }, undefined, d);
    await f.deliver(f.predecessor); await f.deliver(d); const record = await f.deliver(last);
    expect(f.shown.at(-1)).toMatchObject({ changes: [{ before: patchDigest('B\n'), after: patchDigest('C\n') }] });
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('C\n');
    const plan = record.intent.plan;
    await f.files!.rollback(plan, await f.files!.writtenPatch(plan, last));
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('B\n');
  });

  it('R2b: reviewed reversals restore content, undo a deletion and remove an executable addition, then roll back to A', async () => {
    const f = await chain(false, { 'a.txt': ['a base\n', 'A\n'], 'b.txt': ['b base\n', null], 'new': [null, 'new\n', '100755'] }, 'files');
    const d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b base\n', new: null, own: 'B\n' });
    await f.deliver(f.predecessor);
    const record = await f.deliver(d, true), paths = ['a.txt', 'b.txt', 'new', 'own'];
    expect(f.shown.at(-1)).toMatchObject({ files: paths, changes: [{ after: patchDigest('a base\n') }, { before: null }, { after: null }, { before: null }] });
    expect(await f.git('status', '--porcelain')).toBe('?? own');
    await rollback(f, d, record, paths);
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('A\n');
    await expect(lstat(join(f.sourceRoot, 'b.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await lstat(join(f.sourceRoot, 'new'))).mode & 0o777).toBe(0o755);
  });

  it('R2b: changing only the executable bit uses A and restores its permissions', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'a.txt': 'a pred\n' }, 0o755), path = join(f.sourceRoot, 'a.txt');
    await f.deliver(f.predecessor);
    const record = await f.deliver(d, true);
    expect((await lstat(path)).mode & 0o777).toBe(0o755);
    await rollback(f, d, record, ['a.txt']);
    expect((await lstat(path)).mode & 0o777).toBe(0o644);
  });

  it('R2b: returning to the original base while the card is open cannot reuse approval', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'a.txt': 'B\n', 'b.txt': 'other\n' });
    await f.deliver(f.predecessor);
    await expect(f.deliver(d, true, false, () => writeFile(join(f.sourceRoot, 'a.txt'), 'a base\n'))).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    expect(f.shown).toHaveLength(2);
    expect(await f.git('status', '--porcelain')).toBe('');
  });

  it('R2b: a changed mode or type on an addition B removes blocks the entire delivery', async () => {
    const f = await chain(false, { new: [null, 'A\n'] }, 'files'), d = await f.dependent({ new: null, 'b.txt': 'B\n' }), path = join(f.sourceRoot, 'new');
    await f.deliver(f.predecessor);
    await chmod(path, 0o755);
    await expect(f.deliver(d)).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    await chmod(path, 0o600);
    await expect(f.deliver(d)).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    await rm(path); await symlink('a.txt', path);
    await expect(f.deliver(d)).rejects.toMatchObject({ code: 'PATCH_UNSAFE' });
    expect(f.shown).toHaveLength(1);
    expect(await readFile(join(f.sourceRoot, 'b.txt'), 'utf8')).toBe('b base\n');
  });

  it('R2b: SIGKILL after replacing A reports the two lists before any new confirmation', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'a.txt': 'B\n', 'b.txt': 'B\n' });
    await f.deliver(f.predecessor);
    vi.spyOn(f.files!, 'publish').mockImplementationOnce(async (plan, manifest, patch) => {
      await interruptWriter(f.options, plan, manifest, patch);
      throw new Error('writer died');
    });
    let repeat!: () => Promise<unknown>;
    await expect(f.deliver(d, true, false, undefined, send => { repeat = send; })).rejects.toThrow('writer died');
    for (let n = 0; n < 2; n++) await expect(repeat()).rejects.toMatchObject({
      code: 'PATCH_WORKING_TREE_PARTIAL', params: { written: 'a.txt', pending: 'b.txt' } });
    expect(f.shown).toHaveLength(2);
    expect(await readFile(join(f.sourceRoot, 'a.txt'), 'utf8')).toBe('B\n');
    expect(await readFile(join(f.sourceRoot, 'b.txt'), 'utf8')).toBe('b base\n');
  });

  it('R2b: SIGKILL after the first write keeps both lists on the second replay even if the effective paths shrink', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'b.txt': 'B\n' });
    const a = await f.deliver(f.predecessor);
    await f.files!.rollback(a.intent.plan, f.predecessor);
    const { manifest, command } = await f.candidate(d);
    const plan = await new GitIntegrationDelivery(f.options).plan({ schemaVersion: 1, identity: d.identity, commandId: 'kill', integrationCommandId: command.commandId }, manifest, d);
    await interruptWriter(f.options, plan, manifest, (await f.target.observe(d)).effective!.patch);
    for (let n = 0; n < 2; n++) {
      const observed = await f.target.observe(d);
      await expect(f.files!.publish(plan, manifest, observed.effective!.patch, observed)).rejects.toMatchObject({
        code: 'PATCH_WORKING_TREE_PARTIAL', params: { written: 'a.txt', pending: 'b.txt' } });
    }
    expect(await readFile(join(f.sourceRoot, 'b.txt'), 'utf8')).toBe('b base\n');
  });
});

describe.skipIf(process.platform !== 'linux')('chained delivery (accepted-patch edge)', () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])('R2: project files after A (review %s, commit %s)', async (reviewed, commit) => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    await f.deliver(f.predecessor);
    if (commit) await f.git('commit', '-qam', 'land A');
    const preview = await f.target.observe(d);
    await f.deliver(d, reviewed);
    expect(preview.effective?.patch.changes.map(row => row.path)).toEqual(['b.txt']);
    expect(f.shown.at(-1)).toMatchObject({ files: ['b.txt'], changes: [{ path: 'b.txt' }] });
    expect(await readFile(join(f.sourceRoot, 'b.txt'), 'utf8')).toBe('b dep\n');
    expect(await f.git('diff', '--name-only')).toBe(commit ? 'b.txt' : 'a.txt\nb.txt');
  });

  it('R2: a special permission on the inherited file still blocks the write', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    await f.deliver(f.predecessor);
    await chmod(join(f.sourceRoot, 'a.txt'), 0o1644);
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'PATCH_UNSAFE' });
    expect(await f.git('diff', '--name-only')).toBe('a.txt');
  });

  it('R2: the same command finishes a pre-fix false partial and rolls back only B', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    await f.deliver(f.predecessor);
    const record = await f.deliver(d, true, true);
    expect(record.delivered).toBe(true);
    expect(f.shown.at(-1)?.files).toEqual(['b.txt']);
    await rollback(f, d, record, ['b.txt']);
    expect(await f.git('diff', '--name-only')).toBe('a.txt');
  });

  it('R2: an interrupted B still reports its own written and pending paths, never A', async () => {
    const f = await chain(false, { 'new-a.txt': [null, 'new A\n'] }, 'files');
    const d = await f.dependent({ 'b.txt': 'b dep\n', 'new-b.txt': 'new B\n' });
    await f.deliver(f.predecessor);
    await writeFile(join(f.sourceRoot, 'b.txt'), 'b dep\n');
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'PATCH_WORKING_TREE_PARTIAL', params: { written: 'b.txt', pending: 'new-b.txt' } });
    await expect(readFile(join(f.sourceRoot, 'new-b.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('R2: a foreign edit to an already delivered file stops B before confirmation', async () => {
    const f = await chain(false, undefined, 'files'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    await f.deliver(f.predecessor);
    await writeFile(join(f.sourceRoot, 'a.txt'), 'other\n');
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    expect(f.shown).toHaveLength(1);
    expect(await f.git('diff', '--name-only')).toBe('a.txt');
  });

  it('R2: the allowed branch holding A is the parent of B even when HEAD did not move', async () => {
    const f = await chain(false, undefined, 'direct'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    const first = await f.adopt(await f.deliver(f.predecessor));
    const next = await f.adopt(await f.deliver(d, true));
    expect(next.fromCommit).toBe(first.toCommit);
    expect(await f.git('rev-parse', 'HEAD')).toBe(f.base);
    expect(f.shown.at(-1)?.files).toEqual(['b.txt']);
  });

  it('R2: the cumulative patch needs proof of its start to use the adopted base', async () => {
    const f = await chain();
    const d = await f.dependent({ 'b.txt': 'b dep\n' });
    // Cumulative: the dependent carries the predecessor's change (before = original base content) plus its own.
    expect(d.baseCommit).toBe(f.base);
    expect(d.changes.map(change => [change.path, change.before?.text ?? null, change.after?.text ?? null]))
      .toEqual([['a.txt', 'a base\n', 'a pred\n'], ['b.txt', 'b base\n', 'b dep\n']]);
    const adopted = await f.adopt(await f.deliver(f.predecessor));
    expect(adopted).toMatchObject({ status: 'adopted', fromCommit: f.base });
    expect(await f.git('rev-parse', f.targetRef)).toBe(adopted.toCommit);
    // The Git history alone is insufficient. The bound handoff lets the target omit A.
    await expect(assertIntegrationBase(f.raw, d, adopted.toCommit, new SnapshotBudget(limits, Date.now() + 10000))).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
    expect((await f.target.observe(d)).effective?.patch.changes.map(row => row.path)).toEqual(['b.txt']);
  });

  it('delivers the reviewed final bytes when the accepted predecessor changed only the before image', async () => {
    const f = await chain(true), d = await f.dependent({ 'a.txt': 'reviewed text\n' });
    await f.adopt(await f.deliver(f.predecessor));
    const landed = await f.adopt(await f.deliver(d, true));
    expect(await f.git('show', landed.toCommit + ':a.txt')).toBe('reviewed text');
  });
  it.each([[true, false], [true, true], [false, true]])('delivers the reviewed tree after its start (permit %s, undo %s)', async (permit, undo) => {
    const f = await chain(permit), d = await f.dependent({ ...(undo ? { 'a.txt': 'a base\n' } : {}), 'b.txt': 'b dep\n' });
    const first = await f.adopt(await f.deliver(f.predecessor));
    const landed = await f.adopt(await f.deliver(d, true));
    expect(landed.fromCommit).toBe(first.toCommit);
    expect(f.shown.at(-1)?.files).toEqual(undo ? ['a.txt', 'b.txt'] : ['b.txt']);
    expect(await f.git('show', f.targetRef + ':a.txt')).toBe(undo ? 'a base' : 'a pred');
    expect(await f.git('show', f.targetRef + ':b.txt')).toBe('b dep');
  });

  it.each(['missing', 'extra', 'changed'])('refuses the %s path in a reviewed delivery before asking the person', async fault => {
    const f = await chain(true), d = await f.dependent({ 'a.txt': 'reviewed\n', 'b.txt': 'b dep\n' });
    await f.adopt(await f.deliver(f.predecessor));
    const refs = await f.git('show-ref'), read = f.target.effective.bind(f.target);
    expect(await f.git('show', f.targetRef + ':a.txt')).toBe('a pred');
    // Corrupt only the effective change returned to the application, after the real Git history and candidate checks.
    vi.spyOn(f.target, 'effective').mockImplementation(async (...args) => {
      const actual = (await read(...args))!, [a, b] = actual.patch.changes;
      const changes = fault === 'missing' ? [b!] : fault === 'extra' ? [a!, b!, { ...b!, path: 'extra.txt' }]
        : [{ ...a!, after: patchFile(Buffer.from('different\n'), '100644') }, b!];
      return { ...actual, patch: { ...actual.patch, changes } };
    });
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'AGENT_REVIEW_REQUIRED' });
    expect(f.shown).toHaveLength(1);
    expect(await f.git('show-ref')).toBe(refs);
  });

  it('refuses a reviewed reversal when the omitted file holds unrelated content on the target', async () => {
    const f = await chain(true), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' });
    await f.git('checkout', '-q', 'adopted');
    await writeFile(join(f.sourceRoot, 'a.txt'), 'somebody else\n');
    await f.git('commit', '-qam', 'other');
    const refs = await f.git('show-ref');
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'AGENT_REVIEW_REQUIRED' });
    expect(f.shown).toHaveLength(0);
    expect(await f.git('show-ref')).toBe(refs);
  });

  it('refuses an actual three-way merge of a reviewed patch before confirmation', async () => {
    const f = await chain(false, undefined, 'queue'), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b base\nb dep\n' });
    await f.git('checkout', '-q', 'adopted');
    await writeFile(join(f.sourceRoot, 'b.txt'), 'other\nb base\n');
    await f.git('commit', '-qam', 'other');
    const refs = await f.git('show-ref');
    await expect(f.deliver(d, true)).rejects.toMatchObject({ code: 'AGENT_REVIEW_REQUIRED' });
    expect(f.shown).toHaveLength(0);
    expect(await f.git('show-ref')).toBe(refs);
  });
});

describe.skipIf(process.platform !== 'linux')('reviewed delivery through the queue', () => {
  // Real SQLite queue, candidate custody and Git effects. The accepted runs, journals and person’s answers are fixtures.
  it.each([true, false])('R2: the queue driver publishes and adopts the start, then the reviewed dependent (permit %s)', async permit => {
    const f = await chain(permit, undefined, 'queue'), d = await f.dependent({ 'b.txt': 'b dep\n' });
    const db = new DatabaseSync(':memory:');
    try {
      migrateLedger(db, 'allow');
      const queue = new SqliteTargetQueue(db), bounds = { capacity: 2, perTarget: 2, activeTargets: 1, batchSize: 1, batchWindowMs: 1, leaseMs: 10000, verificationTimeoutMs: 10000, revalidations: 2 };
      const app = new TargetQueueApplication(queue, { async authorize() {}, async validate() {} }, bounds, () => {});
      const git = new GitQueueTarget(f.options, 'installation', 'registered', [f.targetRef], []), target = await git.resolveTarget({ kind: 'git-ref', id: f.targetRef });
      const registry = fixtureDockerRegistry(['author']), principal = { ...actor, assurance: 'os-user' as const, scopeIds: ['s'] };
      const graph = taskGraphSchema.parse({ schemaVersion: 4, revision: 1,
        tasks: CHAIN.tasks.map(task => ({ ...task, kind: 'author', acceptanceCriteria: ['exit'] })),
        criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] });
      const execution = (value: typeof graph) => resolveExecutionRegistry(value, registry, { profile() {}, criterion() {} });
      const run = { ...await f.ledger.loadRun(), bindings: [f.predecessor, d].map(({ identity }) => ({ identity, observedKind: 'exited' })), revision: 2, execution: execution(graph), graph: { ...graph,
        tasks: [graph.tasks[0], { ...graph.tasks[1], workInput: { scope: { paths: ['a.txt', 'b.txt'] } } }, { id: 'r', dependencies: ['d'], acceptanceCriteria: ['check'] }],
        criterionDefinitions: [...graph.criterionDefinitions, { id: 'check', evaluator: { id: 'independent-review' }, parameters: { maxCorrections: 1 } }] },
        progress: ['p', 'd', 'r'].map(taskId => ({ taskId, phase: 'accepted' })) } as unknown as RunSnapshot;
      const bytes = new Map<string, Uint8Array>(), artifacts = {
        async put(scopeId: string, data: Uint8Array) { const digest = patchDigest(data); bytes.set(digest, data); return { schemaVersion: 1 as const, scopeId, digest, byteLength: data.length }; },
        async read(_scope: string, receipt: { digest: string }) { return bytes.get(receipt.digest)!; } };
      const authorization = { async authorizeIdentity() {} }, verifier = { async verify() { return principal; } };
      const clock = { sample: () => ({ wallMs: 1000, monotonicMs: 1 }) }, sessions = await LocalOsSessionAuthority.create(['s'], 10000, clock);
      const { issuer, subject } = (await sessions.verifySession(undefined)).principal;
      const context = { bounds, registry, bar: null, maxBytes: limits.maxBytes, principal, artifacts, authorization, queue, async validate() {} };
      let parent = f.base;
      for (const patch of [f.predecessor, d]) {
        const { identity } = patch, commandId = 'queue-' + identity.taskId, receipt = await artifacts.put('s', Buffer.from(JSON.stringify(patch)));
        let stored: IntegrationRecord | null = null, checked: RunSnapshot | null = null, custody: RunWorkspaceCustody | null = null;
        let delivery: IntegrationDeliveryRecord | null = null, adoption: IntegrationAdoptionRecord | null = null;
        const store = { ...f.ledger, async loadBoundDispatch(id: typeof identity) { return { request: { identity: id }, terminal: {}, ...await f.ledger.loadBoundDispatch(id) }; },
          async loadBoundTask() { return run.graph.tasks.find(row => row.id === identity.taskId)!; },
          async loadRun(_scope: string, id: string) { return id === identity.runId ? run : checked; }, async loadRunWorkspaceCustody() { return custody; },
          async loadIntegration() { return stored; }, async claimIntegration(intent: IntegrationRecord['intent']) { return { acquired: true, record: { intent, manifest: null } }; },
          async finishIntegration(intent: IntegrationRecord['intent'], manifest: typeof receipt) { stored = { intent, manifest }; },
          async loadDelivery() { return delivery; }, async findDelivery() { return delivery; },
          async claimDelivery(intent: IntegrationDeliveryRecord['intent']) { return delivery = { intent, delivered: false }; },
          async finishDelivery(intent: IntegrationDeliveryRecord['intent']) { return delivery = { intent, delivered: true }; },
          async assertAdoptionFence() {}, async loadAdoption() { return adoption; },
          async claimAdoption(intent: IntegrationAdoptionRecord['intent'], observed: { repository: string; fence?: { sequence: number } | null }) {
            return adoption = { intent, sequence: (observed.fence?.sequence ?? 0) + 1, repository: observed.repository, settled: false }; },
          async finishAdoption(intent: IntegrationAdoptionRecord['intent']) { return adoption = { ...adoption!, intent, settled: true }; } };
        const patches = new WorkspacePatchApplication(store as never, artifacts, verifier, authorization, limits.maxBytes, 'warn');
        const preparation = createWorkspaceQueuePreparation(context, store, patches, {
          async target() { return f.target; }, delivery: new GitIntegrationDelivery(f.options),
          async provider(record) {
            const source = await gitQueueCandidateSource(record, store as never, artifacts, f.options, limits);
            const provider = new GitRunWorkspaceProvider(new GitWorkspaceBroker(f.options, source));
            return { async capture(candidate) {
              const read = (path: string) => exec('/usr/bin/git', ['-C', source.repositoryRoot, 'show', candidate.candidateVersion + ':' + path]);
              expect((await read('a.txt')).stdout).toBe('a pred\n');
              expect((await read('b.txt')).stdout).toBe(patch === d ? 'b dep\n' : 'b base\n');
              return provider.captureSource(candidate.candidateVersion);
            } };
          },
          async withAdmission(_delivery, work) {
            return work({ async create(command: RunAdmission, _credential: unknown, pin: (replay: boolean) => Promise<RunWorkspaceCustody>) {
              custody = await pin(false);
              checked = { revision: 1, bindings: [{ identity: { ...identity, runId: command.runId } }], graph: command.graph,
                execution: execution(command.graph), progress: [{ taskId: identity.taskId, phase: 'accepted' }] } as unknown as RunSnapshot;
            } } as never);
          },
        });
        const ticket = await app.submit({ schemaVersion: 1, commandId, identity, target, actor, payloadDigest: receipt.digest, policyRevision: 'p',
          outputDigest: receipt.digest, acceptedRevision: 2, submittedAt: 1, deadline: 1000 }, principal);
        await new TargetQueueDriver(app, bounds, preparation, 'test', () => 5).advance([ticket]);
        const ready = queue.load('s', commandId)!;
        expect(ready.state, commandId + ' ' + (ready.reason ?? '')).toBe('awaiting-confirmation');
        expect(ready.candidate?.effectiveVersion).toBe(parent);
        const effects = createWorkspaceQueueEffects({ ...context, allowedTargets: [f.targetRef], document: { schemaVersion: 1, revision: 'p', restrictions: [],
          grants: [{ id: 'run', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals: [{ issuer, subject }], resource: { kind: 'run', ids: 'all' } }] } }, {
          store: store as never, patches, inspection: new WorkspaceIntegrationInspection(store, artifacts, verifier, authorization, limits.maxBytes),
          candidate: f.target, source: new GitRunWorkspaceProvider(new GitWorkspaceBroker(f.options)), clock, known: EMPTY_KNOWN_SECRETS,
          async consent() {}, async sessions() { return sessions; }, async assertAdoptionTarget() {}, evidence: preparation.evidence,
          delivery: fence => new GitIntegrationDelivery(f.options, fence), adoption: fence => new GitIntegrationAdoption(f.options, fence),
          fence: async (binding, owner, epoch) => JSON.stringify(await git.fence(targetQueueKey(binding), owner, epoch)) });
        const batch = prepareTargetBatch([ready], 'publish', bounds, 6, 100);
        const executed = await new TargetBatchExecutor(app, queue, effects, { async assert() {} }, () => 6).execute(batch, { ...batch, operation: 'adopt' });
        expect(executed, JSON.stringify(executed)).toMatchObject({ settledPrefix: 1 });
        expect(queue.load('s', commandId)?.outcome).toBe(patch === d ? 're-prepared+adopted' : 'adopted');
        expect(await f.git('rev-parse', f.targetRef + '^')).toBe(parent);
        parent = await f.git('rev-parse', f.targetRef);
        expect(parent).toBe(ready.verification!.candidateVersion);
        expect(await f.git('show', f.targetRef + ':a.txt')).toBe('a pred');
        expect(await f.git('show', f.targetRef + ':b.txt')).toBe(patch === d ? 'b dep' : 'b base');
      }
    } finally { db.close(); }
  });
});

describe.skipIf(process.platform !== 'linux')('delivery after accepted starts', () => {
  it('BeUser permit R3: with its accepted start known, the dependent is delivered after it, also where both changed one file', async () => {
    const f = await chain(true), d = await f.dependent({ 'a.txt': 'a dep\n', 'b.txt': 'b dep\n' }), first = await f.adopt(await f.deliver(f.predecessor));
    const landed = await f.adopt(await f.deliver(d)); expect(landed).toMatchObject({ status: 'adopted', fromCommit: first.toCommit });
    expect([await f.git('show', `${f.targetRef}:a.txt`), await f.git('show', `${f.targetRef}:b.txt`)]).toEqual(['a dep', 'b dep']);
    expect(await f.git('diff', '--name-only', first.toCommit, landed.toCommit)).toBe('a.txt\nb.txt');
  });
  // Review REV-330 P1 (2026-12-26): the card, the permit and the delivery read one change, the one that really moves the branch.
  const facts = (patch: WorkspacePatch) => { const { paths, added, removed } = workspacePatchChangeFacts(patch, { status: 'unscoped' } as never); return { paths, added, removed }; };
  it('its candidate\'s change is what its yes writes: the lines it removes from its start are counted, and what its start left is not', async () => {
    const f = await chain(true, { 'long.txt': [null, 'line\n'.repeat(301)], 'package.json': [null, '{}\n'] }), d = await f.dependent({ 'long.txt': 'short\n' }); expect(facts(d)).toMatchObject({ added: 2, removed: 0 });
    const first = await f.adopt(await f.deliver(f.predecessor)), { manifest } = await f.candidate(d, 'seen'), effective = await f.target.effective(manifest, d);
    expect(effective!.startsProven).toBe(true); expect(facts(effective!.patch)).toEqual({ paths: ['long.txt'], added: 1, removed: 301 }); expect((await f.target.observe(d)).effective).toEqual(effective);
    const landed = await f.adopt(await f.deliver(d)); expect(await f.git('diff', '--numstat', first.toCommit, landed.toCommit)).toBe('1\t301\tlong.txt'); expect(f.shown.at(-1)).toMatchObject({ files: ['long.txt'], added: 1, removed: 301 });
  });
  it('a place its start already changed is its own change only where it touches it again', async () => {
    const f = await chain(true, { 'package.json': [null, '{}\n'] }), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor));
    expect(facts((await f.target.observe(d)).effective!.patch).paths).toEqual(['b.txt']);
    const g = await chain(true, { 'package.json': [null, '{}\n'] }), again = await g.dependent({ 'package.json': '{"a":1}\n' }); await g.adopt(await g.deliver(g.predecessor));
    expect(facts((await g.target.observe(again)).effective!.patch)).toEqual({ paths: ['package.json'], added: 1, removed: 1 });
  });
  it.each([
    ['a branch put back before its start', async (f: Awaited<ReturnType<typeof chain>>) => { await f.git('update-ref', f.targetRef, f.base); }, ['a.txt', 'b.txt', 'package.json']],
    ['a branch that holds only one file of its start', async (f: Awaited<ReturnType<typeof chain>>) => { await f.git('update-ref', f.targetRef, f.base); await f.git('checkout', '-q', 'adopted');
      await writeFile(join(f.sourceRoot, 'a.txt'), 'a pred\n'); await f.git('-c', 'gc.auto=0', 'commit', '-qam', 'by hand'); }, ['b.txt', 'package.json']],
  ])('on %s its start is not proven and its change counts what is missing', async (_name, put, paths) => {
    const f = await chain(true, { 'a.txt': ['a base\n', 'a pred\n'], 'package.json': [null, '{}\n'] }), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor)); await put(f);
    const { manifest } = await f.candidate(d), effective = (await f.target.effective(manifest, d))!; expect(effective.startsProven).toBe(false); expect(facts(effective.patch).paths).toEqual(paths);
  });
  it('a start whose patch cannot be read proves nothing', async () => {
    const f = await chain(true), d = await f.dependent({ 'b.txt': 'b dep\n' }), { toCommit } = await f.adopt(await f.deliver(f.predecessor)), starts = patchStartsOf(CHAIN, 'd', new Map([['p', f.predecessor]]))!;
    const read = (value: typeof starts) => assertIntegrationBase(f.raw, d, toCommit, new SnapshotBudget(limits, Date.now() + 10000), value);
    expect((await read(starts)).startsProven).toBe(true); expect((await read({ ...starts, left: null })).startsProven).toBe(false); await expect(read(patchStartsOf(CHAIN, 'd', new Map())!)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
  });
  it('the proof holds for the candidate\'s own base only: a branch put back after it, also between the answer and the move, is not moved', async () => {
    const f = await chain(true), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor)); const back = () => f.git('update-ref', f.targetRef, f.base);
    const { manifest } = await f.candidate(d, 'decided'); expect((await f.target.effective(manifest, d))!.startsProven).toBe(true); const record = await f.deliver(d); expect(record.intent.plan).toMatchObject({ effectiveBaseCommit: (manifest as { effectiveBaseCommit: string }).effectiveBaseCommit });
    await expect(f.adopt(record, back)).rejects.toMatchObject({ code: 'ADOPTION_BASE_CHANGED' }); expect(await f.git('rev-parse', f.targetRef)).toBe(f.base);
    await expect(f.adopt(record)).rejects.toBeDefined(); expect(await f.git('rev-parse', f.targetRef)).toBe(f.base);
  });
  it('a start\'s deletion and mode change arrive before it like its other changes', async () => {
    const f = await chain(true, { 'a.txt': ['a base\n', null], 'run.sh': [null, 'true\n', '100755'] }), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor));
    const { effective } = await f.target.observe(d); expect(effective!.startsProven).toBe(true); expect(facts(effective!.patch).paths).toEqual(['b.txt']); await f.adopt(await f.deliver(d)); expect(await f.git('ls-tree', '--name-only', f.targetRef)).toBe('b.txt\nrun.sh');
    const g = await chain(true, { 'run.sh': [null, 'true\n', '100755'] }), plain = await g.dependent({ 'run.sh': 'true\n' }, 0o644); await g.adopt(await g.deliver(g.predecessor)); const own = (await g.target.observe(plain)).effective!;
    expect(own.startsProven).toBe(true); expect(own.patch.changes.map(row => [row.path, row.before?.mode, row.after?.mode])).toEqual([['run.sh', '100755', '100644']]);
  });
  it('a card\'s read of its change is bounded in time and entries, and past the bound it is an error, never the stored patch', async () => {
    const f = await chain(true), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor)); const { manifest } = await f.candidate(d);
    await expect(f.target.effective(manifest, d, Date.now() - 60_000)).rejects.toMatchObject({ code: 'PATCH_LIMIT', detail: 'time' }); expect(await f.target.effective(null, d)).toEqual(await f.target.effective(manifest, d));
    await expect(assertIntegrationBase(f.raw, d, (manifest as { effectiveBaseCommit: string }).effectiveBaseCommit, new SnapshotBudget({ ...limits, maxEntries: 3 }, Date.now() + 10000), patchStartsOf(CHAIN, 'd', new Map([['p', f.predecessor]])))).rejects.toMatchObject({ code: 'PATCH_LIMIT', detail: 'entries' });
  });
  it('finding the target for a card is inside the same time bound: slow Git commands do not each get their own', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dn-card-git-')); roots.push(root); const slow = join(root, 'git'), path = join(root, 'target'); await mkdir(path, { mode: 0o700 }); await writeFile(slow, '#!/bin/sh\nexec sleep 5\n', { mode: 0o755 });
    const git = { gitExecutable: slow, timeoutMs: 600, outputBytes: 1000 }, began = Date.now();
    await expect(resolveGitWorkTarget(root, { git: cardReadGit(git, began), workTargets: { targets: [{ id: 'x', path, baseRef: 'refs/heads/x' }] } } as never, { root, bootstrapConfigPath: join(root, 'c.json') })).rejects.toBeDefined(); expect(Date.now() - began).toBeLessThan(1200);
  });
  it('without a permit or handoff receipt there are no starts: nothing more is read or said, and the advanced base still refuses', async () => {
    const f = await chain(false, undefined, 'no-receipt'), d = await f.dependent({ 'b.txt': 'b dep\n' }), { manifest } = await f.candidate(d); expect(await f.target.effective(manifest, d)).toBeNull(); expect(Object.keys(await f.target.observe(d)).sort()).toEqual(['digest', 'head', 'source']);
    await f.adopt(await f.deliver(f.predecessor)); await expect(f.target.observe(d)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
  });
  it.each([['somebody else\'s change', ['a other\n']], ['a change that was put back', ['a other\n', 'a pred\n']], ['the start taken back', ['a base\n']]])('BeUser permit R3: %s on a path of the dependent is still an advanced base', async (_name, later) => {
    const f = await chain(true), d = await f.dependent({ 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor));
    await expect(f.target.observe(d)).resolves.toBeDefined();
    await f.git('checkout', '-q', 'adopted');
    for (const text of later) { await writeFile(join(f.sourceRoot, 'a.txt'), text); await f.git('-c', 'gc.auto=0', 'commit', '-qam', 'later'); }
    await expect(f.target.observe(d)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
  });
});

describe.skipIf(process.platform !== 'linux')('reversals and reattempts after accepted starts', () => {
  // L429: a path the worker put back to the Run's first content is not in its patch; after its start was delivered it must still be undone.
  it.each<[string, Contents, Record<string, string | null>, number | undefined, string]>([
    ['a change', { 'a.txt': ['a base\n', 'a pred\n'] }, { 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }, undefined, '100644 a.txt\n100644 b.txt'],
    ['an addition', { 'new.txt': [null, 'new\n'] }, { 'new.txt': null, 'b.txt': 'b dep\n' }, undefined, '100644 a.txt\n100644 b.txt'],
    ['a deletion', { 'a.txt': ['a base\n', null] }, { 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }, undefined, '100644 a.txt\n100644 b.txt'],
    ['a mode change', { 'a.txt': ['a base\n', 'a base\n', '100755'] }, { 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }, 0o644, '100644 a.txt\n100644 b.txt'],
  ])('L429: the dependent undoes %s of its start, with and without a permit, also through the queue', async (_name, first, edit, mode, tree) => {
    for (const [permit, queue] of [[true], [false], [true, 'queue'], [false, 'queue']] as const) {
      const f = await chain(permit, first, queue), d = await f.dependent(edit, mode); expect(d.changes.map(row => row.path)).toEqual(['b.txt']);
      await f.adopt(await f.deliver(f.predecessor)); await f.adopt(await f.deliver(d));
      expect((await f.git('ls-tree', f.targetRef)).split('\n').map(row => row.replace(/ blob \S+\t/u, ' ')).join('\n')).toBe(tree);
      expect([await f.git('show', `${f.targetRef}:a.txt`), await f.git('show', `${f.targetRef}:b.txt`)]).toEqual(['a base', 'b dep']);
    }
  });

  it('L429: before its start is delivered the dependent leaves the path as it is; somebody else\'s later change of it is never overwritten', async () => {
    for (const permit of [true, false]) {
      const f = await chain(permit), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' });
      await f.adopt(await f.deliver(d)); expect([await f.git('show', `${f.targetRef}:a.txt`), await f.git('show', `${f.targetRef}:b.txt`)]).toEqual(['a base', 'b dep']);
      const g = await chain(permit), again = await g.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }); await g.adopt(await g.deliver(g.predecessor));
      await g.git('checkout', '-q', 'adopted'); await writeFile(join(g.sourceRoot, 'a.txt'), 'a other\n'); await g.git('-c', 'gc.auto=0', 'commit', '-qam', 'later');
      await expect(g.target.observe(again)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
    }
  });

  it.each<[string, readonly string[], string | null]>([
    ['changed and put back to the start\'s content', ['a other\n', 'a pred\n'], null],
    ['put back to the first content and then to the start\'s', ['a base\n', 'a pred\n'], null],
    ['put back to the first content', ['a base\n'], 'a base'],
  ])('L429: after its start arrived, a path somebody else %s is not undone', async (_name, later, left) => {
    for (const permit of [true, false]) {
      const f = await chain(permit), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }); await f.adopt(await f.deliver(f.predecessor));
      await f.git('checkout', '-q', 'adopted');
      for (const text of later) { await writeFile(join(f.sourceRoot, 'a.txt'), text); await f.git('-c', 'gc.auto=0', 'commit', '-qam', 'later'); }
      if (left === null) { await expect(f.target.observe(d)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' }); continue; }
      expect((await f.target.observe(d)).effective!.patch.changes.map(row => row.path)).toEqual(['b.txt']);
    }
  });

  it('L429: content like its start\'s that came after somebody else\'s change, not from the start, is left as it is', async () => {
    const f = await chain(true), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' }); await f.git('checkout', '-q', 'adopted');
    for (const text of ['a other\n', 'a pred\n']) { await writeFile(join(f.sourceRoot, 'a.txt'), text); await f.git('-c', 'gc.auto=0', 'commit', '-qam', 'later'); }
    expect((await f.target.observe(d)).effective!.patch.changes.map(row => row.path)).toEqual(['b.txt']);
  });

  it('L429: a path two starts wrote one after the other is undone, whatever order the graph names them in', async () => {
    const f = await chain(), names = ['d', 'm', 'p'], graph = { tasks: names.map((id, at) => ({ id, dependencies: names.slice(at + 1, at + 2).map(taskId => ({ taskId, startFrom: 'accepted-patch' })) })) };
    const middle = { ...f.predecessor, identity: identity('m'), changes: [{ ...f.predecessor.changes[0]!, after: patchFile(Buffer.from('a mid\n'), '100644') }] };
    const last = { ...f.predecessor, identity: identity('d'), changes: [{ path: 'b.txt', before: patchFile(Buffer.from('b base\n'), '100644'), after: patchFile(Buffer.from('b dep\n'), '100644') }] }, all = [f.predecessor, middle, last];
    await f.git('checkout', '-q', 'adopted'); for (const text of ['a pred\n', 'a mid\n']) { await writeFile(join(f.sourceRoot, 'a.txt'), text); await f.git('-c', 'gc.auto=0', 'commit', '-qam', 'start'); }
    for (const permit of [true, false]) {
      const starts = await permitPatchStarts({ async loadRun() { return { proposal: permit ? { permit: {} } : null, graph, bindings: names.map(id => ({ identity: identity(id), observedKind: 'exited' })), progress: names.map(taskId => ({ taskId, phase: 'accepted' })) }; },
        async loadBoundDispatch({ taskId }: { taskId: string }) { return { patch: receiptOf(all.find(row => row.identity.taskId === taskId)!) }; },
        async receipt(_scope: string, id: string) { const at = names.findIndex(name => id === handoffEventCommandId(identity(name))), from = all.find(row => row.identity.taskId === names[at + 1]); return from ? { snapshot: { identity: identity(names[at]!) }, command: JSON.stringify({ schemaVersion: 1, identity: identity(names[at]!), events: [{ kind: 'workspace-started-from-patch', source: from.identity, digest: receiptOf(from).digest }] }) } : null; } } as never,
      { async read(_scope: string, { digest }: { digest: string }) { return Buffer.from(JSON.stringify(all.find(row => receiptOf(row).digest === digest))); } } as never, limits.maxBytes, 'service')(last);
      const effective = await assertIntegrationBase(f.raw, last, await f.git('rev-parse', 'adopted'), new SnapshotBudget(limits, Date.now() + 10000), starts);
      expect(effective.patch.changes.map(row => [row.path, row.before?.text, row.after?.text])).toEqual([['a.txt', 'a mid\n', 'a base\n'], ['b.txt', 'b base\n', 'b dep\n']]);
      expect(patchAfterStarts(last, starts).changes).toEqual(effective.patch.changes); // what an order says before the starts arrive
    }
  });

  it('owner 387: who may not read the later part is not told what it put back, only that it is not known', async () => {
    const f = await chain(); await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' });
    const refused = async ({ taskId }: { taskId: string }) => { if (taskId === 'd') throw new Error('POLICY_DENIED'); };
    await expect(f.undoneAs(refused, 'd')).rejects.toThrow('POLICY_DENIED'); expect(await f.undoneAs(refused)).toEqual([]); expect(await f.undoneAs(async () => {}, 'd')).toHaveLength(1);
    const run = { graph: CHAIN, identity: { scopeId: 's', runId: 'chain' } } as RunSnapshot;
    expect(await carriedParts(() => null as never, run, 'p', () => [], () => f.undoneAs(refused, 'd'))).toBe('unknown');
  });

  it('owner 387: the dependent that undid its start is delivered first; delivering the start then brings the change back, and is said to', async () => {
    const back = [{ taskId: 'd', how: 'undone' }];
    for (const permit of [true, false]) {
      const f = await chain(permit), d = await f.dependent({ 'a.txt': 'a base\n', 'b.txt': 'b dep\n' });
      expect(await f.undone()).toEqual([]); await f.adopt(await f.deliver(d)); expect(await f.git('show', `${f.targetRef}:a.txt`)).toBe('a base');
      expect(await f.undone('d')).toEqual(back); await f.adopt(await f.deliver(f.predecessor)); expect(await f.git('show', `${f.targetRef}:a.txt`)).toBe('a pred');
      expect([await f.undone('d', 'p'), await f.undone('p', 'd')]).toEqual([back, []]); // the start's own later adoption; the usual order
      const kept = await chain(permit); await kept.dependent({ 'b.txt': 'b dep\n' }); expect(await kept.undone('d')).toEqual([]);
    }
  });

  it('alpha.47 S5b: the conflicting dependent is re-attempted once on the adopted base and then delivers; a second conflict is final', async () => {
    const f = await chain(false, undefined, 'no-receipt');
    const d = await f.dependent({ 'b.txt': 'b dep\n' }), adopted = await f.adopt(await f.deliver(f.predecessor));
    await expect(f.target.observe(d)).rejects.toMatchObject({ code: 'PATCH_BASE_ADVANCED' });
    // The product decision on the settled ticket: eligible exactly because the predecessor's own ticket was adopted on this target.
    const graph = { schemaVersion: 4, revision: 1, criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }],
      tasks: [{ id: 'p', kind: 'coding', dependencies: [], acceptanceCriteria: ['exit'] }, { id: 'd', kind: 'coding', dependencies: [{ taskId: 'p', startFrom: 'accepted-patch' }], acceptanceCriteria: ['exit'] }] };
    const run = { graph, progress: ['p', 'd'].map(taskId => ({ taskId, phase: 'accepted', unresolvedEffects: false, eligibility: { kind: 'immediate' } })),
      bindings: ['p', 'd'].map(taskId => ({ identity: identity(taskId), observedKind: 'exited' })), execution: { tasks: ['p', 'd'].map(taskId => ({ taskId, profile: {} })) } } as unknown as RunSnapshot;
    const binding = { schemaVersion: 1, installationId: 'i', adapter: { id: 'git', version: 1 }, resourceBinding: 'a'.repeat(64), target: { kind: 'git-ref', id: f.targetRef } } as const;
    const ticket = (taskId: string, outcome: string, reattempt?: object) => ({ key: 'k', state: 'settled', outcome, reason: outcome === 'adopted' ? null : 'PATCH_BASE_ADVANCED', batchDigest: null,
      request: targetQueueRequestSchema.parse({ schemaVersion: 1, commandId: `ticket-${taskId}`, identity: identity(taskId), target: binding, actor, payloadDigest: 'b'.repeat(64),
        policyRevision: 'p', outputDigest: 'c'.repeat(64), acceptedRevision: 1, submittedAt: 1, deadline: 2, deliveryIntent: 'service-reattempt',
        ...(reattempt ? { actor: queueServiceActor(actor), reattempt } : {}) }) }) as unknown as TargetQueueRecord;
    expect(reattemptEligibility(ticket('d', 'conflict-needs-reattempt'), run, 1, () => 'workspace-only', [])).toBe('DELIVERY_REATTEMPT_NOT_ELIGIBLE');
    expect(reattemptEligibility(ticket('d', 'conflict-needs-reattempt'), run, 1, () => 'workspace-only', [ticket('p', 'adopted')])).toBeNull();
    expect(reattemptGraph(run, 'd').tasks).toEqual([{ id: 'd', kind: 'coding', dependencies: [], acceptanceCriteria: ['exit'] }]);
    // The new Attempt runs on the adopted tip: its own change only, against the current version, and it delivers and adopts.
    const again = await f.rerun(adopted.toCommit, { 'b.txt': 'b dep\n' });
    expect(again.baseCommit).toBe(adopted.toCommit);
    expect(again.changes.map(change => [change.path, change.before?.text ?? null, change.after?.text ?? null])).toEqual([['b.txt', 'b base\n', 'b dep\n']]);
    await expect(f.target.observe(again)).resolves.toBeDefined();
    const landed = await f.adopt(await f.deliver(again));
    expect(landed).toMatchObject({ status: 'adopted', fromCommit: adopted.toCommit });
    expect([await f.git('show', `${f.targetRef}:a.txt`), await f.git('show', `${f.targetRef}:b.txt`)]).toEqual(['a pred', 'b dep']);
    // Bound 1: had the re-attempt met an advanced base again, its lineage would end typed for a human, not loop.
    const second = ticket('d', 'conflict-needs-reattempt', { sourceCommandId: 'ticket-d', intentCommandId: 'ticket-d', count: 1, cause: 'PATCH_BASE_ADVANCED', approvedBy: actor });
    expect(reattemptEligibility(second, run, 1, () => 'workspace-only', [ticket('p', 'adopted')])).toBe('DELIVERY_REATTEMPT_EXHAUSTED');
  });
});
