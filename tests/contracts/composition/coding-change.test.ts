import { copyFile, cp, mkdtemp, mkdir, readFile, rename, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi, type TestContext } from 'vitest';
import { FileArtifactStore, readMonitorLedger, openSqliteAttemptStore } from '#adapters/index.js';
import * as adapters from '#adapters/index.js';
import { patchDigest, patchExclusions, projectMonitorRun } from '#engine/index.js';
import { acceptConfiguredSentencePatch, applyConfiguredPersonRunLifecycle, evaluateConfiguredTask } from '../../../src/composition/core/runs/index.js';
import { applyRunLifecycle, inspectRun, previewConfiguredWorkspacePatch } from '../../../src/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { main } from '#surfaces/index.js';
import { inspectMonitor } from '../../../src/composition/core/monitor/index.js';
import { automationMarker, getConfigFieldDefault, t } from '#platform/index.js';
import { ArtifactError } from '#capabilities/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { emptySnapshot } from '../../fixtures/monitor/snapshots.js';
import { clearConfigCache, prepareProductDirectory, resolveGlobalScopePaths } from '#platform/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixtureConfig() {
  const root = await mkdtemp(join(tmpdir(), 'coding-change-')); roots.push(root);
  const project = join(root, 'project'); await mkdir(join(project, '.deckent'), { recursive: true });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'data') } }));
  const home = join(root, 'home'), options = { env: { HOME: home, USERPROFILE: home } };
  return { root, project, options };
}
async function assertUnsupported(f: Awaited<ReturnType<typeof fixtureConfig>>, platform = process.platform) {
  await expect(openConfiguredAttemptStore(f.project, { ...f.options, platform })).rejects.toMatchObject({ code: 'MANAGED_FILE_UNSUPPORTED' });
  expect(() => new FileArtifactStore({ root: join(f.root, 'data', 'artifacts'), maxBytes: 65536 })).toThrow(expect.objectContaining({ code: 'ARTIFACT_UNSUPPORTED' }));
  await expect(stat(join(f.root, 'data'))).rejects.toMatchObject({ code: 'ENOENT' });
}
const reportLine = (report: unknown) => JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', ...(report === null ? { status: 'unavailable', reason: 'missing' } : { status: 'reported', report }) });
const workerReport = (checks: unknown[] = []) => reportLine({ schemaVersion: 1, summary: 'done', changedFiles: ['test.txt'], checks, openIssues: [] });
async function fixture(context: TestContext, files: number | null, noChangeAllowed?: boolean, stdout = workerReport()) {
  const { root, project, options } = await fixtureConfig();
  if (process.platform === 'win32') {
    await assertUnsupported({ root, project, options });
    context.skip('MANAGED_FILE_UNSUPPORTED / ARTIFACT_UNSUPPORTED: coding evaluation requires POSIX managed ledger/artifacts; refusal before storage effects verified');
  }
  const opened = await openConfiguredAttemptStore(project, options); opened.store.close();
  const identity = { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: opened.layout.revision };
  const graph = { schemaVersion: 3 as const, revision: 1, tasks: [{ id: 't', kind: 'coding', dependencies: [], acceptanceCriteria: ['exit'] }],
    criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
  const execution = structuredClone(fixtureExecution(graph));
  const codingGraph = { ...graph, tasks: graph.tasks.map(task => ({ ...task, workInput: { schemaVersion: 1, task: 'Write a test', scope: { paths: ['test.txt'] }, acceptance: 'Test added',
    model: { channelId: 'test-channel', modelId: 'test-model', auxiliaryModelIds: [] }, ...(noChangeAllowed === undefined ? {} : { noChangeAllowed }) } })) };
  // Trusted ledger fixture: only evaluation composition is under test; admission compilation has its own tests.
  execution.criteria[0]!.evaluator.implementation = { id: 'process-exit', version: 1 };
  const store = await openSqliteAttemptStore(opened.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  const actor = { id: 'fixture', issuer: 'test', subject: 'fixture' };
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  await store.createRun({ commandId: 'create', actor, identity: { runId: 'r', scopeId: 's', layoutRevision: identity.layoutRevision }, graph: codingGraph, execution, now: 0,
    policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
  await store.reserveRunTasks({ commandId: 'reserve', actor, scopeId: 's', runId: 'r', expectedRevision: 0, now: 0, identities: [identity] });
  const claim = { owner: 'fixture', request: { protocolVersion: 1 as const, identity, workspace: '/private/workspace', argv: ['test'] } };
  await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
  const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(opened.layout, 'artifacts'), maxBytes: 65536 });
  await store.retainDispatchOutput(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }))));
  await store.finishDispatch(claim, { handle: 'h', exitCode: 0, interrupted: false });
  if (files !== null) await store.retainDispatchPatch(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity: files === 2 ? { ...identity, generation: 2 } : identity,
    source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'c'.repeat(64) }, baseCommit: 'a'.repeat(40), snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions,
    changes: files ? [{ path: 'test.txt', before: null, after: { mode: '100644', text: 'test\n', digest: patchDigest('test\n') } }] : [] }))));
  store.close();
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(join(root, 'data/policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'test', restrictions: [], grants: [
    { id: 'inspect', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
    // Run inspection authority is required before evaluation returns the same authorized view as `run inspect`.
    { id: 'run', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
    { id: 'evaluation', effect: 'allow', actions: ['evaluate', 'read-output', 'recover-output'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: ['a'] } },
  ] }), { mode: 0o600 });
  return { project, options, identity, path: opened.path, layout: opened.layout, claim, artifacts, command: { schemaVersion: 1 as const, commandId: 'evaluation', identity, expectedRevision: 2 } };
}
it('resolves Windows fixture home and refuses ledger/artifacts before effects (native Windows or platform-property simulation)', async () => {
  const f = await fixtureConfig(), original = Object.getOwnPropertyDescriptor(process, 'platform')!, platform = process.platform;
  const home = platform === 'win32' ? f.options.env.USERPROFILE : 'C:\\fixture\\home';
  expect(resolveGlobalScopePaths('win32', { ...f.options.env, USERPROFILE: home }).home).toBe(home);
  expect(() => resolveGlobalScopePaths('win32', { HOME: f.options.env.HOME })).toThrow(expect.objectContaining({ code: 'HOME_NOT_RESOLVED' }));
  // Keep native path/config parsing on POSIX; simulate only the storage capability branch.
  Object.defineProperty(process, 'platform', { ...original, value: 'win32' });
  try { await assertUnsupported(f, platform); }
  finally { Object.defineProperty(process, 'platform', original); }
});
it.for([[0, undefined, 'failed'], [1, undefined, 'accepted'], [0, true, 'accepted'], [0, false, 'failed']] as const)(
  'coding patch files=%s noChangeAllowed=%s -> %s and immutable replay', async ([files, allowed, phase], context) => {
    const f = await fixture(context, files, allowed); const first = await evaluateConfiguredTask(f.project, f.command, f.options);
    expect(first.evaluation.run.tasks[0]!.phase).toBe(phase);
    if (phase === 'failed') expect(first.evaluation.run.tasks[0]).toHaveProperty('notAcceptedReason', 'no-change-produced');
    expect(await evaluateConfiguredTask(f.project, f.command, f.options)).toEqual(first);
    const snapshot = await inspectMonitor(f.project, f.options), worker = snapshot.installs[0]!.workers[0]!;
    expect(worker.human?.evaluation).toBe(phase === 'failed' ? 'rejected' : 'accepted');
    if (phase === 'failed') expect(worker.human?.evaluationReason).toBe('no-change-produced');
    else expect(worker.human).not.toHaveProperty('evaluationReason');
    const surface = await loadMonitorSurface();
    for (const locale of ['en', 'tr'] as const) {
      const detail = surface.buildMonitorView(snapshot, locale, true).tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().flat().map(span => span.text).join('\n');
      const reason = t('task.acceptance.noChangeProduced', {}, locale), empty = t('monitor.human.emptyPatch', {}, locale);
      if (phase === 'failed') { expect(detail.split(reason)).toHaveLength(2); expect(detail).not.toContain(empty); }
      else { expect(detail).not.toContain(reason); if (files === 0) expect(detail).toContain(empty); }
    }
    // The evaluation reply's Tasks are the canonical Run inspection view: the same ledger projection plus the authorized result briefs.
    const inspected = (await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!;
    expect(first.evaluation.run.tasks).toEqual(inspected.tasks); expect(first.evaluation.run.tasks[0]!.resultBrief).toBeDefined();
  });

it('missing coding patch is parked; a new retained patch returns once without extending the deadline', async context => {
  const f = await fixture(context, null, true);
  const first = await evaluateConfiguredTask(f.project, f.command, f.options);
  expect(first.evaluation.run.tasks[0]).toMatchObject({ phase: 'awaiting-decision', decision: { reason: 'evaluation-not-ready' } });
  const store = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid');
  try { await store.retainDispatchPatch(f.claim, await f.artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity: f.identity,
    source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'c'.repeat(64) }, baseCommit: 'a'.repeat(40), snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: [] })))); }
  finally { store.close(); }
  const command = { ...f.command, commandId: 'return', expectedRevision: first.evaluation.run.revision };
  const accepted = await evaluateConfiguredTask(f.project, command, f.options);
  expect(accepted.evaluation.run.tasks[0]!.phase).toBe('accepted');
  expect(await evaluateConfiguredTask(f.project, command, f.options)).toEqual(accepted);
});
it.for(['en', 'tr'] as const)('real acceptance ledger reaches inspect and monitor text (%s)', async (locale, context) => {
  const f = await fixture(context, 0); const result = await evaluateConfiguredTask(f.project, f.command, f.options);
  const message = locale === 'en' ? 'Not accepted: no change produced.' : 'Kabul edilmedi: değişiklik üretilmedi.';
  const reading = await readMonitorLedger(f.path, { busyTimeoutMs: 20, maxRuns: 10 });
  const run = projectMonitorRun({ run: reading.runs[0]!, approvals: [], pool: reading.pools[0]!, workers: new Map(), observedAt: Date.now() });
  expect(run.tasks[0]!.evaluation.reason).toBe('no-change-produced');
  const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] };
  const surface = await loadMonitorSurface();
  expect(surface.renderMonitorText(snapshot, { locale, width: 200, ascii: true })).toContain(message);
  const out: string[] = [], err: string[] = [];
  expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r', '--lang', locale], { env: { NO_COLOR: '1' },
    stdout: { write(value: string) { out.push(value); } }, stderr: { write(value: string) { err.push(value); } },
    async inspectRun() { return { schemaVersion: 1 as const, layout: f.layout, run: result.evaluation.run }; } })).toBe(0);
  expect(out.join('')).toContain(message); expect(err).toEqual([]);
});

it('inspect and evaluate put the untrusted open issue before any environment advice', async context => {
  const stdout = reportLine({ schemaVersion: 1, summary: 'partial', changedFiles: ['one.md'], openIssues: ['two.md edit_file failed'],
    checks: [{ command: 'check', outcome: 'not-run', checkId: 'unit', role: 'acceptance' }] });
  const f = await fixture(context, 1, undefined, stdout), result = await evaluateConfiguredTask(f.project, f.command, f.options);
  const snapshot = await inspectMonitor(f.project, f.options), surface = await loadMonitorSurface();
  for (const locale of ['en', 'tr'] as const) {
    const hint = locale === 'en' ? 'check the problem the worker reported (unverified): two.md edit_file failed' : 'işçinin bildirdiği şu sorunu kontrol edin (doğrulanmadı): two.md edit_file failed';
    const monitor = surface.renderMonitorText(snapshot, { locale, width: 200, ascii: true });
    expect(monitor).toContain(hint);
    expect(monitor).not.toContain('deckent config set admission.registry');
    for (const args of [['run', 'inspect', '--scope', 's', '--id', 'r'],
      ['task', 'evaluate', '--scope', 's', '--run', 'r', '--task', 't', '--attempt', 'a', '--generation', '1',
        '--layout-revision', f.identity.layoutRevision, '--command-id', 'evaluation', '--expected-revision', '2']]) {
      let text = '';
      expect(await main([...args, '--lang', locale], { env: { NO_COLOR: '1' }, stdout: { write(value: string) { text += value; } },
        async inspectRun() { return { schemaVersion: 1 as const, layout: f.layout, run: result.evaluation.run }; }, async evaluateTask() { return result; } })).toBe(0);
      expect(text).toContain(t('task.acceptance.checkNotRun', {}, locale));
      expect(text).toContain(hint);
      expect(text).not.toContain('deckent config set admission.registry');
    }
  }
});

it('an explicitly allowed no-change task still refuses a foreign retained patch without mutation', async context => {
  const f = await fixture(context, 2, true);
  await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject({ code: 'TASK_EVIDENCE_INVALID' });
  const store = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid');
  try { expect((await store.loadRun('s', 'r'))!.progress[0]!.phase).toBe('evaluating'); expect(await store.loadRunReceipt('s', 'evaluation')).toBeNull(); }
  finally { store.close(); }
});

// R5 (owner D5a): a work task's clean exit without a valid structured result report fails with a typed, retry-classifiable reason.
// The report stays a claim: a valid report never accepts by itself (the patch and criteria still decide), it only removes this floor.
it.for([
  ['no report record', 1, '', 'report-missing', 'task.acceptance.reportMissing'],
  ['worker-declared missing report', 1, reportLine(null), 'report-missing', 'task.acceptance.reportMissing'],
  ['no report and no change (report cause first)', 0, '', 'report-missing', 'task.acceptance.reportMissing'],
  ['duplicate report records', 1, `${workerReport()}\n${workerReport()}`, 'report-invalid', 'task.acceptance.reportInvalid'],
  ['schema-invalid report', 1, reportLine({ schemaVersion: 1, summary: 'done' }), 'report-invalid', 'task.acceptance.reportInvalid'],
  ['oversized report', 1, JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'unavailable', reason: 'oversized' }), 'report-invalid', 'task.acceptance.reportInvalid'],
  ['failed acceptance check claim', 1, workerReport([{ command: 'npm test', outcome: 'failed', checkId: 'unit', role: 'acceptance' }]), 'declared-check-not-passed', 'task.acceptance.checkNotPassedOrUnconfirmed'],
  ['acceptance check last outcome not passed', 1, workerReport([{ command: 'npm test', outcome: 'passed', checkId: 'unit', role: 'acceptance' }, { command: 'npm test', outcome: 'failed', checkId: 'unit', role: 'acceptance' }]), 'declared-check-not-passed', 'task.acceptance.checkNotPassedOrUnconfirmed'],
  // Walk B8 F1: the monitor reads the typed reason without the worker's report, so it names both readings (inspect names the outcome).
  // PRE-7: a last outcome `not-run` still fails the task, under its own observed reason (never an environment verdict).
  ['acceptance check last outcome not run', 1, workerReport([{ command: 'npm test', outcome: 'passed', checkId: 'unit', role: 'acceptance' }, { command: 'npm test', outcome: 'not-run', checkId: 'unit', role: 'acceptance' }]), 'acceptance-check-not-run', 'task.acceptance.checkNotRun'],
] as const)('exit 0 with %s -> failed/%s, shown by inspect and monitor (EN/TR)', async ([, files, stdout, reason, key], context) => {
  const f = await fixture(context, files, undefined, stdout); const result = await evaluateConfiguredTask(f.project, f.command, f.options);
  expect(result.evaluation.run.tasks[0]).toMatchObject({ phase: 'failed', notAcceptedReason: reason });
  expect(await evaluateConfiguredTask(f.project, f.command, f.options)).toEqual(result);
  const reading = await readMonitorLedger(f.path, { busyTimeoutMs: 20, maxRuns: 10 });
  const run = projectMonitorRun({ run: reading.runs[0]!, approvals: [], pool: reading.pools[0]!, workers: new Map(), observedAt: Date.now() });
  expect(run.tasks[0]!.evaluation.reason).toBe(reason);
  const surface = await loadMonitorSurface();
  for (const locale of ['en', 'tr'] as const) {
    const text = surface.renderMonitorText({ ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] }, { locale, width: 200, ascii: true });
    expect(text).toContain(t(key, {}, locale)); expect(text).not.toContain(t('task.acceptance.noChangeProduced', {}, locale));
    // PRE-7 (lead): the not-run reason names its next step (declare the requirement on the task's template); other reasons do not.
    expect(text.includes('deckent config set admission.registry')).toBe(reason === 'acceptance-check-not-run');
  }
});
it.for([
  ['exploratory failed check', workerReport([{ command: 'npm run lint', outcome: 'failed', checkId: 'lint', role: 'exploratory' }])],
  ['untyped failed check (legacy claim)', workerReport([{ command: 'npm run lint', outcome: 'failed' }])],
  ['acceptance check re-run until passed', workerReport([{ command: 'npm test', outcome: 'failed', checkId: 'unit', role: 'acceptance' }, { command: 'npm test', outcome: 'passed', checkId: 'unit', role: 'acceptance' }])],
  ['worker CLI without a structured result channel', JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'unavailable', reason: 'unsupported' })],
] as const)('exit 0 with a patch and %s -> accepted as before', async ([, stdout], context) => {
  const f = await fixture(context, 1, undefined, stdout); const result = await evaluateConfiguredTask(f.project, f.command, f.options);
  expect(result.evaluation.run.tasks[0]!.phase).toBe('accepted'); expect(result.evaluation.run.tasks[0]).not.toHaveProperty('notAcceptedReason');
});
it('a valid report never accepts by itself: no patch fails as no-change-produced; an unconfirmed check waits for a witnessed person\'s accept of its patch', async context => {
  const f = await fixture(context, 0, undefined, workerReport([{ command: 'npm test', outcome: 'passed', checkId: 'unit', role: 'acceptance' }]));
  const result = await evaluateConfiguredTask(f.project, f.command, f.options);
  expect(result.evaluation.run.tasks[0]).toMatchObject({ phase: 'failed', notAcceptedReason: 'no-change-produced' });
  // Owner 266: an acceptance check the worker could not confirm (none failed or not run) holds the task for a person, never accepts or fails it.
  const unknown = workerReport([{ command: 'npm test', outcome: 'unknown', checkId: 'unit', role: 'acceptance' }]);
  const g = await fixture(context, 1, undefined, unknown), waiting = (await evaluateConfiguredTask(g.project, g.command, g.options)).evaluation.run;
  expect(waiting.tasks[0]).toMatchObject({ phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } });
  const command = (extra: object = {}, revision = waiting.revision) => ({ schemaVersion: 1, commandId: `accept-${randomUUID()}`, scopeId: 's', runId: 'r', taskId: 't',
    action: 'accept', expectedRevision: revision, ...extra });
  // The person surfaces carry what their patch read showed (its target binding and receipt digest; lead 4069-1).
  const show = async (f = g) => { const read = await previewConfiguredWorkspacePatch(f.project, f.identity, f.options); return { binding: read.binding, patch: read.receipt.digest }; };
  const accept = async (extra: object = {}, options = g.options, seen?: { binding: string; patch: string }) => applyConfiguredPersonRunLifecycle(g.project, command(extra), options, seen ?? await show());
  const unchanged = async () => expect((await inspectRun(g.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, g.options)).run!.revision).toBe(waiting.revision);
  // The person entry without a witnessed terminal (a script, an AI) is refused before any card; nothing is written.
  await expect(accept({ attemptId: 'a' })).rejects.toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' });
  const witness = vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  // The person entry runs outside this test runner's own agent or CI markers (the refusal under a marker is asserted below).
  for (const [name, value] of Object.entries(process.env)) if (automationMarker({ [name]: value }, getConfigFieldDefault('cli').agentEnvironment)) vi.stubEnv(name, '');
  try {
    // Lead 4061-1: the public SDK never accepts it, even at a witnessed terminal; nor does the person entry under an agent marker.
    await expect(applyRunLifecycle(g.project, command({ attemptId: 'a' }), g.options)).rejects.toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' });
    await expect(accept({ attemptId: 'a' }, { ...g.options, env: { ...g.options.env, [getConfigFieldDefault('cli').agentEnvironment[0]!]: '1' } })).rejects.toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' });
    await expect(accept()).rejects.toMatchObject({ code: 'RUN_DECISION_ATTEMPT_STALE' });
    // The retained patch is read through its authorized read in the accept call itself: an unreadable patch refuses with no receipt.
    const seen = await show(), unreadable = vi.spyOn(FileArtifactStore.prototype, 'read').mockRejectedValueOnce(new ArtifactError('ARTIFACT_CORRUPT'));
    try { await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'PATCH_CORRUPT' }); } finally { unreadable.mockRestore(); }
    await unchanged();
    // Lead 4061-2: the live witness is checked again at write time; a terminal gone between the broker and the write refuses, nothing is written.
    const before = witness.mock.calls.length; witness.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' });
    expect(witness.mock.calls.length - before).toBe(2); await unchanged();
    // Lead 4065-2: the patch shown, the policy locked and the ledger written stay in the first context: a project that moves to another ledger
    // after the patch was read refuses inside the lock, before anything is written.
    const config = join(g.project, '.deckent/config.json'), kept = await readFile(config, 'utf8'), read = FileArtifactStore.prototype.read;
    const moved = vi.spyOn(FileArtifactStore.prototype, 'read').mockImplementationOnce(async function (this: FileArtifactStore, ...args) {
      const bytes = await read.apply(this, args); await writeFile(config, kept.replace('/data"', '/moved"')); clearConfigCache(); return bytes; });
    try { await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' }); }
    finally { moved.mockRestore(); await writeFile(config, kept); clearConfigCache(); }
    await unchanged();
    // Lead 4069-1: while the question is open the project moves to a copy of its ledger with the same identities, Run and revision: the accept of
    // what was shown refuses there before anything is written, in either ledger.
    const data = JSON.parse(kept).layout.root as string, copy = `${data}-copy`; await cp(data, copy, { recursive: true });
    await writeFile(config, kept.replace('/data"', '/data-copy"')); clearConfigCache();
    try {
      await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' });
      const other = new DatabaseSync(g.path.replace(data, copy), { readOnly: true });
      try {
        expect(other.prepare('SELECT revision FROM runs').get()).toEqual({ revision: waiting.revision });
        expect(other.prepare("SELECT count(*) AS n FROM run_receipts WHERE command LIKE '%\"accept\"%'").get()).toEqual({ n: 0 });
      } finally { other.close(); }
    } finally { await writeFile(config, kept); clearConfigCache(); }
    await unchanged();
    // The same target whose retained patch is now another one than the one shown refuses too.
    const other = await g.artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity: g.identity,
      source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'c'.repeat(64) }, baseCommit: 'a'.repeat(40), snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions,
      changes: [{ path: 'other.txt', before: null, after: { mode: '100644', text: 'other\n', digest: patchDigest('other\n') } }] })));
    const raw = new DatabaseSync(g.path), record = String(raw.prepare('SELECT record FROM dispatches').get()!.record), swap = (value: string) => raw.prepare('UPDATE dispatches SET record=?').run(value);
    try { swap(JSON.stringify({ ...JSON.parse(record), patch: other })); await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' }); }
    finally { swap(record); raw.close(); }
    await unchanged();
    // Lead 4077-1: after the last patch read and before the writer opens, the ledger at the same path is replaced by a consistent copy (same
    // identities, Run and revision, another retained patch): the write transaction refuses on its file and on the shown patch; the copy is untouched.
    const ledger = g.path, staged = `${ledger}.staged`, original = `${ledger}.original`, sealed = (path: string) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try { return [db.prepare('SELECT revision FROM runs').get(), db.prepare("SELECT count(*) AS n FROM run_receipts WHERE command LIKE '%\"accept\"%'").get(), db.prepare('SELECT count(*) AS n FROM audit_events').get()]; }
      finally { db.close(); }
    };
    const checkpoint = new DatabaseSync(ledger); checkpoint.exec('PRAGMA wal_checkpoint(TRUNCATE)'); checkpoint.close(); await copyFile(ledger, staged);
    const replica = new DatabaseSync(staged); replica.prepare('UPDATE dispatches SET record=?').run(JSON.stringify({ ...JSON.parse(record), patch: other })); replica.close();
    const baseline = sealed(staged); let reads = 0;
    const replaced = vi.spyOn(FileArtifactStore.prototype, 'read').mockImplementation(async function (this: FileArtifactStore, ...args) {
      const bytes = await read.apply(this, args); if (++reads === 2) { await rename(ledger, original); await rename(staged, ledger); } return bytes; }); // the second read is the write-time one
    try { await expect(accept({ attemptId: 'a' }, g.options, seen)).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' }); expect(reads).toBe(2); expect(sealed(ledger)).toEqual(baseline); }
    finally { replaced.mockRestore(); await rename(original, ledger); }
    await unchanged();
    const accepted = (await accept({ attemptId: 'a', commandId: 'person-accept' }))!.lifecycle.run, recorded = sealed(ledger);
    // Lead 4079: the same command repeated after the accept (the public entry, nothing shown) returns the first receipt and writes nothing; one
    // that names another shown patch conflicts.
    expect((await applyRunLifecycle(g.project, command({ attemptId: 'a', commandId: 'person-accept' }), g.options))!.lifecycle.run).toEqual(accepted);
    // Lead 4081: also with no attempt named (the CLI resolved it the first time); another named attempt conflicts.
    expect((await applyRunLifecycle(g.project, command({ commandId: 'person-accept' }), g.options))!.lifecycle.run).toEqual(accepted);
    await expect(applyRunLifecycle(g.project, command({ attemptId: 'other', commandId: 'person-accept' }), g.options)).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
    await expect(accept({ attemptId: 'a', commandId: 'person-accept' }, g.options, { ...seen, patch: 'e'.repeat(64) })).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
    expect(sealed(ledger)).toEqual(recorded);
    // No model pin here, so no verified model evidence: the record says unverified, and the accept names the unconfirmed check (254).
    expect(accepted.tasks[0]).toMatchObject({ phase: 'accepted', acceptedEvidence: 'model-unverified', acceptedCause: 'worker-check-unknown', resultBrief: { evaluation: { verdict: 'accepted-unverified' } } });
    const db = new DatabaseSync(g.path, { readOnly: true });
    try {
      const decision = db.prepare('SELECT record FROM audit_events').all().map(row => JSON.parse(String(row.record)).event).filter(event => event.subject.kind === 'run-lifecycle');
      expect(decision).toEqual([expect.objectContaining({ schemaVersion: 3, subject: expect.objectContaining({ action: 'accept', deciderClass: 'human-tty', attemptId: 'a',
        evidence: 'worker-check-unknown', requiredAssurance: 'peer-session', metAssurance: 'peer-session' }) })]);
      // The receipt carries the same levels the audit sealed (rechecked at write time).
      const receipt = db.prepare('SELECT command FROM run_receipts').all().map(row => JSON.parse(String(row.command))).filter(row => row.action === 'accept');
      expect(receipt).toEqual([expect.objectContaining({ attemptId: 'a', decision: expect.objectContaining({ requiredAssurance: 'peer-session', metAssurance: 'peer-session' }) })]);
    } finally { db.close(); }
    const sentence = await fixture(context, 1, undefined, unknown), initial = (await evaluateConfiguredTask(sentence.project, sentence.command, sentence.options)).evaluation.run;
    const order = command({ attemptId: 'a' }, initial.revision), retained = await show(sentence);
    const acceptOrder = (patch: string) => acceptConfiguredSentencePatch(sentence.project, order, sentence.options, retained.binding, patch);
    await expect(acceptOrder('0'.repeat(64))).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' });
    expect((await acceptOrder(retained.patch))!.lifecycle.run.tasks[0]).toMatchObject({ phase: 'accepted', acceptedCause: 'worker-check-unknown' });
    const ledgerRead = new DatabaseSync(sentence.path, { readOnly: true });
    try {
      const events = ledgerRead.prepare('SELECT record FROM audit_events').all().map(row => JSON.parse(String(row.record)).event);
      expect(events.find(event => event.subject.commandId === order.commandId)).toMatchObject({ schemaVersion: 6,
        subject: { action: 'accept', deciderClass: 'human-tty', attemptId: 'a', patchShown: false, sentencePatch: retained.patch } });
    } finally { ledgerRead.close(); }
    // Lead 4061-4: without a retained patch the unconfirmed report keeps its reason, its output digest recorded on the decision; the accept is refused
    // for lack of a usable patch. A patch retained later returns the task once to the same decision, now acceptable; a reject keeps the reason.
    const decide = async (f: typeof g, action: 'accept' | 'reject', revision: number) => {
      const decision = { schemaVersion: 1, commandId: `${action}-${randomUUID()}`, scopeId: 's', runId: 'r', taskId: 't', action, expectedRevision: revision };
      return action === 'accept' ? applyConfiguredPersonRunLifecycle(f.project, { ...decision, attemptId: 'a' }, f.options, await show(f)) : applyRunLifecycle(f.project, decision, f.options);
    };
    for (const action of ['accept', 'reject'] as const) {
      const h = await fixture(context, null, undefined, unknown), bare = (await evaluateConfiguredTask(h.project, h.command, h.options)).evaluation.run;
      expect(bare.tasks[0]).toMatchObject({ phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } });
      if (action === 'reject') { expect((await decide(h, 'reject', bare.revision))!.lifecycle.run.tasks[0]).toMatchObject({ phase: 'failed', notAcceptedReason: 'worker-check-unknown' }); continue; }
      await expect(decide(h, 'accept', bare.revision)).rejects.toMatchObject({ code: 'PATCH_UNAVAILABLE' });
      const ledger = await openSqliteAttemptStore(h.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid');
      try {
        expect((await ledger.loadRun('s', 'r'))!.progress[0]!.decision!.evidenceDigests).toContain((await ledger.loadBoundDispatch(h.identity))!.output!.digest);
        await ledger.retainDispatchPatch(h.claim, await h.artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity: h.identity,
          source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'c'.repeat(64) }, baseCommit: 'a'.repeat(40), snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions,
          changes: [{ path: 'test.txt', before: null, after: { mode: '100644', text: 'test\n', digest: patchDigest('test\n') } }] }))));
      } finally { ledger.close(); }
      const returned = (await evaluateConfiguredTask(h.project, { ...h.command, commandId: 'return', expectedRevision: bare.revision }, h.options)).evaluation.run;
      expect(returned.tasks[0]).toMatchObject({ phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } });
      expect((await decide(h, 'accept', returned.revision))!.lifecycle.run.tasks[0]).toMatchObject({ phase: 'accepted', acceptedCause: 'worker-check-unknown' });
    }
  } finally { witness.mockRestore(); vi.unstubAllEnvs(); }
});
