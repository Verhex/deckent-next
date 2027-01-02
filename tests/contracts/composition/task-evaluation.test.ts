import { setProjectSecret } from '#composition/core/secrets/index.js';
import { expectRecordedEvaluation } from '../support/run-cost-observation.js';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRun, inspectRun, evaluateTask, inspectMonitor, inspectConfiguredWorkerTranscript } from '../../../src/index.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { resolveTaskDecision } from '#domain/index.js';
import { main } from '#surfaces/index.js';
import { renderRunInspect } from '#surfaces/core/cli-run/index.js';
import { runProgressionErrorText } from '#surfaces/core/cli-admin/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { advanceConfiguredRun, prepareConfiguredRunRuntime } from '#composition/core/run-progression/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { hostBound } from '../support/host-bounds.js';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
// Exercise the production runtime operation map without opening a service or broadening its public API.
// eslint-disable-next-line no-restricted-imports
import { createConfiguredRuntimeOperations } from '#composition/core/runtime-service/internal/operations.js';
import { withQueueContext } from '#composition/core/runtime-service/index.js';
import { applyConfiguredRunLifecycle, parkConfiguredRunProgression, advanceConfiguredRunLifecycle, evaluateConfiguredTask } from '../../../src/composition/core/runs/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { FileArtifactStore, FilePolicySource, GitWorkspaceBroker, openSqliteAttemptStore, readMonitorRunResults } from '#adapters/index.js';
import { checkConfiguredWorkspaceIntegration } from '#composition/core/workspace-patch/index.js';
import { executeConfiguredTask } from '#composition/core/execution/index.js';
import { clearConfigCache, loadConfig, prepareProductDirectory } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';

const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const lateExits = ['late', 'forged', 'missing', 'partial', 'plain', 'expired', 'reject', 'close'] as const;
type LateExit = typeof lateExits[number];
type ExitScenario = LateExit | 'hung' | 'lost' | 'no-output' | 'race' | 'unsafe' | 'legacy' | 'other';
async function fixture(exitCode: number, acceptedExitCodes = [0], stdout = 'private output', twoTasks = false, unbound = false, expiry?: 'verified' | 'forged', observerFirst = false, automatic: boolean | ExitScenario = false) {
  const runRuntime = { ...(automatic === 'hung' ? { maxConcurrentRuns: 1 } : {}), pollIntervalMs: 20, failureBackoffMs: 20, maxConsecutiveFailures: 2 };
  const root = await mkdtemp(join(tmpdir(), 'deckent-configured-evaluation-')); roots.push(root);
  const project = join(root, 'project'); const data = join(root, 'data'); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const configPath = join(project, '.deckent/config.json'); const registry = fixtureDockerRegistry(['purchase']);
  await writeFile(configPath, JSON.stringify({ layout: { root: data }, artifacts: { maxBytes: 16_777_216 },
    ...(automatic ? { runRuntime } : {}), admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry } }));
  const options = { env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') } }; const opened = await openConfiguredAttemptStore(project, options);
  await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } }); opened.store.close();
  const os = userInfo(); const principals = [{ issuer: hostname(), subject: String(os.uid) }];
  const policy = async (evaluate: boolean, readOutput: boolean | readonly string[] = true, inspect: boolean | 'require-approval' = true, cancel = true) => {
    // The service may be checking the previous policy while this fixture changes the grant.
    const next = join(data, 'policy.next');
    await writeFile(next, JSON.stringify({ schemaVersion: 1, revision: evaluate ? 'allow' : 'deny', restrictions: [], grants: [
      ...(automatic ? [
        { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
        { id: 'resume', effect: 'allow', actions: ['resume'], scopes: ['s'], principals, resource: { kind: 'run-decision', ids: ['r'] } },
      ] : []),
      { id: 'run', effect: 'allow', actions: inspect === true ? ['create', 'inspect', ...automatic === 'legacy' ? ['cancel', 'reserve'] : automatic && cancel ? ['cancel'] : []] : ['create'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
      ...(inspect === 'require-approval' ? [{ id: 'inspect-approval', effect: 'require-approval', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } }] : []),
      { id: 'pool', effect: 'allow', actions: automatic ? ['use', 'inspect'] : ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
      ...(evaluate ? [{ id: 'evaluation', effect: 'allow', actions: readOutput === true ? ['evaluate', 'read-output'] : ['evaluate'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: twoTasks ? ['a', 'a2'] : ['a'] } }] : []),
      ...(Array.isArray(readOutput) ? [{ id: 'selected-output', effect: 'allow', actions: ['read-output'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: readOutput } }] : []),
    ] }), { mode: 0o600 });
    await rename(next, join(data, 'policy.json'));
  };
  await policy(true);
  if (automatic) await ensureConfiguredTerminalIdentity(project, 's', options);
  const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'purchase', dependencies: [], acceptanceCriteria: ['exit'] }],
    criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept configured process exits', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes } }] };
  if (twoTasks) graph.tasks.push({ id: 't2', kind: 'purchase', dependencies: [], acceptanceCriteria: ['exit'] });
  if (unbound) graph.tasks.push({ id: 'unbound', kind: 'purchase', dependencies: [], acceptanceCriteria: ['exit'] });
  await createRun(project, { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph }, options);
  const identity = { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: opened.layout.revision };
  const reopen = () => openSqliteAttemptStore(opened.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  let store = await reopen();
  const actor = { id: 'fixture', issuer: 'test', subject: 'service' };
  expect((await store.loadRun('s', 'r'))!.progress[0]!.eligibility).toEqual({ kind: 'immediate' });
  await store.reserveRunTasks({ commandId: 'reserve', actor, scopeId: 's', runId: 'r', expectedRevision: 0, now: 0, identities: [identity] });
  const request = { protocolVersion: 1 as const, identity, workspace: '/private/workspace', argv: ['private-task-command'] }; const claim = { owner: 'fixture-worker', request };
  await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
  const artifactRoot = await prepareProductDirectory(opened.layout, 'artifacts'); const artifacts = new FileArtifactStore({ root: artifactRoot, maxBytes: 65536 });
  const envelope = { schemaVersion: 1, identity, completeness: automatic === 'partial' ? 'partial' : 'complete', stdout, stderr: '' };
  const receipt = await artifacts.put('s', Buffer.from(JSON.stringify(envelope)));
  let workerApprovalExpiry;
  if (expiry) {
    const { openLocalIntegrityAuthority, openSqliteApprovalStore } = await import('#adapters/index.js');
    const { requestAgentToolApproval, approvalRequestDigest, expireApproval } = await import('#engine/core/approval/index.js');
    const { loadConfiguredScopeContext } = await import('#composition/core/scoped-request/index.js');
    const context = await loadConfiguredScopeContext(project, 's', options, 'read');
    const integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, true);
    const journal = openSqliteApprovalStore(opened.path, context.config.storage.sqlite);
    try {
      const turnId = 'turn', argsDigest = 'e'.repeat(64), now = Date.now();
      const card = requestAgentToolApproval(journal.store, integrity, { scopeId: 's', requester: actor, policyRevision: 'allow',
        summary: 'Call', createdAt: now - 100, expiresAt: now - 1, origin: { kind: 'worker-tool-call', identity, turnId, argsDigest, resourceDigest: 'a'.repeat(64) },
        subject: { kind: 'agent-tool-call', turnId, round: 1, index: 0, tool: 'write_file', toolVersion: 1, resource: 'file', argsDigest } });
      expireApproval(journal.store, integrity, card);
      workerApprovalExpiry = { schemaVersion: 1 as const, identity, turnId, callId: 'call', round: 1, index: 0, approvalId: card.request.approvalId,
        requestDigest: expiry === 'verified' ? approvalRequestDigest(card.request) : '0'.repeat(64), actionDigest: card.request.actionDigest,
        operationKey: null, cause: 'request-deadline' as const, observedAt: now, enteredEffect: false as const };
    } finally { journal.close(); }
  }
  const observed = { handle: 'fixture-handle', exitCode, interrupted: null };
  const result = { ...observed, interrupted: false, ...(workerApprovalExpiry ? { workerApprovalExpiry } : {}) };
  const command = { schemaVersion: 1 as const, commandId: 'evaluation', identity, expectedRevision: 2 };
  if (observerFirst && automatic !== 'hung') await store.finishDispatch(claim, observed);
  if (!['no-output', 'hung', ...lateExits].includes(String(automatic))) await store.retainDispatchOutput(claim, receipt);
  if (!observerFirst) await store.finishDispatch(claim, result);
  if (typeof automatic === 'string') store.close();
  else if (automatic) {
    store.close();
    const controller = new AbortController(), errors: string[] = [];
    let turns = 0, launches = 0;
    const loop = await prepareConfiguredRunRuntime(project, {
      onRun() { turns++; }, onError(_query, error) { errors.push(error.code); },
    }, async () => { launches++; throw new Error('Unexpected execution'); }, options);
    const running = loop.run(controller.signal);
    try {
      // Hold back the second writer for more completed turns than the failure limit, independent of host speed.
      await expect.poll(() => turns > (observerFirst ? runRuntime.maxConsecutiveFailures : 0) || errors.includes('RUN_PROGRESSION_PARKED'),
        { timeout: hostBound(5000) }).toBe(true);
      store = await reopen();
      try {
        const before = (await store.loadRun('s', 'r'))!;
        if (observerFirst) {
          expect.soft(before).toMatchObject({ revision: 2, state: { kind: 'running' }, progress: [{ phase: 'evaluating' }] });
          expect.soft(await store.hasTaskEvaluation(identity, 1)).toBe(false);
        } else expect(before.state).toMatchObject({ reason: 'worker-approval-expired' });
        await store.finishDispatch(claim, observerFirst ? result : observed);
        expect((await store.readDispatch(request))!.terminal).toEqual(result);
        expect((await store.load('s', identity.attemptId))!.revision).toBe(1);
        if (observerFirst) await expect.poll(async () => (await store.loadRun('s', 'r'))!.state.kind,
          { timeout: hostBound(5000) }).toBe('parked');
        const final = (await store.loadRun('s', 'r'))!;
        expect.soft(errors).toEqual([]);
        expect.soft(final).toMatchObject({ revision: 3, state: { kind: 'parked', reason: 'worker-approval-expired' },
          progress: [{ phase: 'pending' }], workerApprovalWaits: [{ status: 'awaiting-decision' }] });
        expect.soft(await store.hasTaskEvaluation(identity, 1)).toBe(true);
        expect(launches).toBe(0);
      } finally { store.close(); }
    } finally { controller.abort(); await running; }
  } else if (expiry) {
    const attempt = await store.load('s', identity.attemptId);
    store.close();
    // Reopen inside the race, with complete output already visible. The same command will be replayed after the second writer.
    const between = evaluateConfiguredTask(project, command, options);
    if (observerFirst) await expect.soft(between).rejects.toMatchObject({ code: 'TASK_EVALUATION_NOT_READY' });
    else if (expiry === 'forged') await expect(between).rejects.toThrow();
    else expect((await between).evaluation.run.state).toMatchObject({ reason: 'worker-approval-expired' });
    store = await reopen();
    const sealed = await store.loadRunReceipt('s', command.commandId);
    if (observerFirst || expiry === 'forged') {
      expect.soft(sealed?.snapshot.state ?? null).toBeNull();
      expect.soft(await store.hasTaskEvaluation(identity, 1)).toBe(false);
      expect.soft((await store.loadRun('s', 'r'))!.revision).toBe(2);
    } else expect(sealed?.snapshot.state).toMatchObject({ reason: 'worker-approval-expired' });
    await store.finishDispatch(claim, observerFirst ? result : observed);
    expect(attempt?.revision).toBe(1);
    expect(await store.load('s', identity.attemptId)).toEqual(attempt);
    const saved = (await store.readDispatch(request))!.terminal;
    expect(saved).toEqual(result);
    expect((await store.finishDispatch(claim, result)).terminal).toEqual(saved);
    await expect(store.finishDispatch(claim, { ...result, workerApprovalExpiry: { ...workerApprovalExpiry!, callId: 'different' } })).rejects.toThrow('DISPATCH_CONFLICT');
  }
  if (!automatic) store.close();
  const snapshot = async () => {
    const current = await openConfiguredAttemptStore(project, options);
    try { return { run: await current.store.loadRun('s', 'r'), receipt: await current.store.loadRunReceipt('s', command.commandId) }; }
    finally { current.store.close(); }
  };
  return { project, data, configPath, options, path: opened.path, command, policy, snapshot, reopen, claim, result, artifactRoot, actor, receipt, observed };
}

async function verifyHungExit() {
  const { project, options, command: { identity }, reopen, claim, observed, policy } =
    await fixture(1, [0], '', false, false, undefined, true, 'hung');
  const monitor = () => inspectMonitor(project, options);
  // One open execution, one service turn slot. Only the observer finishes, while the executor cannot return.
  const controller = new AbortController(), drain = Promise.withResolvers<void>(), errors: string[] = [];
  let launches = 0, turns = 0;
  const loop = await prepareConfiguredRunRuntime(project, {
    onRun() { turns++; }, onError(_query, error) { errors.push(error.code); },
  }, async () => { launches++; await drain.promise; }, options);
  // Keep both grant changes inside the hung turn, but never replace the inode during a guarded policy read.
  let tail = Promise.resolve();
  function ordered<T>(operation: () => Promise<T>) {
    const result = tail.then(operation);
    tail = result.then(() => {}, () => {});
    return result;
  }
  const store = await reopen(), load = FilePolicySource.prototype.load;
  const reads = vi.spyOn(FilePolicySource.prototype, 'load').mockImplementation(function (this: FilePolicySource) {
    return ordered(() => load.call(this));
  });
  const running = loop.run(controller.signal);
  const poll = { timeout: hostBound(5000) };
  try {
    await expect.poll(() => launches, poll).toBe(1);
    await ordered(() => policy(false));
    await store.finishDispatch(claim, observed);
    const wait = await store.startExitEvidenceWait(identity, 1);
    const deadline = wait!.exitEvidenceWait!.deadline;
    await expect.poll(() => errors.includes('POLICY_DENIED'), poll).toBe(true);
    expect((await store.loadRun('s', 'r'))?.revision).toBe(2);
    expect((await monitor()).installs[0]?.pools[0]).toMatchObject({ inFlight: 1, executing: 0 });
    await ordered(() => policy(true));
    await expect.poll(async () => (await store.loadRun('s', 'r'))?.progress[0]?.phase, poll).toBe('awaiting-decision');
    expect(await store.loadRun('s', 'r')).toMatchObject({ revision: 3, progress: [{ decision: { exitEvidenceDeadline: deadline } }] });
    expect((await monitor()).installs[0]?.pools[0]).toMatchObject({ inFlight: 0, executing: 0 });
    expect(await store.hasTaskEvaluation(identity, 1)).toBe(false);
    expect({ launches, turns }).toEqual({ launches: 1, turns: 0 });
    expect(new Set(errors)).toEqual(new Set(['POLICY_DENIED']));
  } finally { controller.abort(); drain.resolve(); try { await running; } finally { reads.mockRestore(); store.close(); } }
}

/** Revision 4: the first task rejected after its worker exit details went missing, its independent task pending; else an accepted first task. */
async function exitRun(rejected: boolean) {
  const f = await fixture(0, [0], '', false, true, undefined, rejected, rejected ? 'reject' : 'other');
  const { project, options, command, reopen } = f, query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
  let deadline: number | undefined;
  if (rejected) {
    const store = await reopen(), clock = vi.spyOn(Date, 'now');
    const witness = vi.spyOn(await import('#adapters/index.js'), 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    try {
      expect(await evaluateConfiguredTask(project, command, options, 'require', 'exit-deadlines')).toBe('waiting');
      deadline = (await store.loadBoundDispatch(command.identity))!.exitEvidenceWait!.deadline;
      clock.mockReturnValue(deadline);
      expect(await evaluateConfiguredTask(project, command, options, 'require', 'exit-deadlines')).toBe('recorded');
      await applyConfiguredRunLifecycle(project, { ...query, commandId: 'reject', action: 'reject', taskId: 't', expectedRevision: 3 }, options);
    } finally { clock.mockRestore(); witness.mockRestore(); store.close(); }
  } else await evaluateConfiguredTask(project, command, options);
  return { ...f, query, deadline };
}
const repeatAgain = { en: 'run the request again', tr: 'isteği yeniden çalıştırın' } as const;
const reconcileStep = { en: 'Do not rerun', tr: 'Yeniden çalıştırmayın' } as const;
/** K09 R8: a Run-bound Git operation whose next step repeats the work (WORK_TARGET_CHANGED), in the CLI's person-facing words. */
async function verifyRepeatAdvice(mode: 'repeat-rejected' | 'repeat-ordinary' | 'repeat-unreadable') {
  const rejected = mode !== 'repeat-ordinary', readable = mode !== 'repeat-unreadable';
  const { project, data, configPath, options, command, policy, snapshot } = await exitRun(rejected);
  if (!readable) await policy(true, true, false);
  const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'base');
  const clone = join(project, '..', 'clone'), gitSettings = { gitExecutable: realpathSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()), timeoutMs: 10_000, outputBytes: 65_536 };
  git('clone', '--quiet', project, clone);
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.execution = { git: gitSettings, workTargets: { schemaVersion: 2, targets: [{ id: 'clone', kind: 'git', path: clone, baseRef: 'refs/heads/main' }] } };
  await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
  const workspaceRoot = await prepareProductDirectory((await loadConfig(project, options)).productLayout, 'workspaces');
  const base = await new GitWorkspaceBroker({ ...gitSettings, sourceRoot: project, workspaceRoot }).captureSourceBase();
  const store = await openConfiguredAttemptStore(project, options);
  try { await store.store.resolveRunWorkspaceCustody({ schemaVersion: 1, scopeId: 's', runId: 'r', baseRevision: base.baseCommit,
    source: { schemaVersion: 1, adapter: base.adapter, sourceFingerprint: base.sourceFingerprint } }); } finally { store.store.close(); }
  const policyPath = join(data, 'policy.json'), document = JSON.parse(await readFile(policyPath, 'utf8'));
  document.grants.push({ id: 'target', effect: 'allow', actions: ['use'], scopes: ['s'], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }],
    resource: { kind: 'work-target', ids: ['clone'] } });
  await writeFile(policyPath, JSON.stringify(document));
  const persisted = await snapshot(), { identity } = command;
  for (const locale of ['en', 'tr'] as const) {
    let errorText = '';
    expect(await main(['task', 'integration-check', '--scope', 's', '--run', 'r', '--task', 't', '--attempt', 'a', '--generation', '1',
      '--layout-revision', identity.layoutRevision, '--lang', locale], { stdout: { write() {} }, stderr: { write(value: string) { errorText += value; } },
      checkWorkspaceIntegration: (_root, input) => checkConfiguredWorkspaceIntegration(project, input, options) })).not.toBe(0);
    expect(errorText).toContain('WORK_TARGET_CHANGED');
    // The step that finishes this result where it was made stays; only the repeat clause depends on the Run's exit evidence.
    expect.soft(errorText).toContain(locale === 'en' ? 'To finish it in the project' : 'Projede bitirmek için');
    if (!rejected) { expect.soft(errorText).toContain(repeatAgain[locale]); continue; }
    expect.soft(errorText).not.toContain(repeatAgain[locale]);
    expect.soft(errorText).toContain(readable ? reconcileStep[locale] : 'deckent run inspect --scope s --id r');
  }
  // K09 R9: the delivery queue reads the same state for a ticket of this Run through its configured context, under the caller's Run read.
  expect(await withQueueContext(project, 's', options, undefined, true, context => context.exitReconciliation({ scopeId: 's', runId: 'r' })))
    .toBe(rejected ? readable ? 'pending' : 'unknown' : undefined);
  expect(await snapshot()).toEqual(persisted);
}
/** K09 R8: a pre-launch refusal of the Run's independent task whose sentence repeats the work, as task execution reports it. */
async function verifyLaunchAdvice() {
  const { project, data, options, reopen, query } = await exitRun(true);
  const policyPath = join(data, 'policy.json'), document = JSON.parse(await readFile(policyPath, 'utf8'));
  document.grants.push({ id: 'execute', effect: 'allow', actions: ['execute'], scopes: ['s'], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }],
    resource: { kind: 'attempt', ids: ['b'] } });
  await writeFile(policyPath, JSON.stringify(document));
  const store = await reopen(), layoutRevision = (await store.loadRun('s', 'r'))!.identity.layoutRevision;
  const identity = { scopeId: 's', runId: 'r', taskId: 'unbound', attemptId: 'b', generation: 1, layoutRevision };
  try { await store.reserveRunTasks({ commandId: 'reserve-unbound', actor: { id: 'fixture', issuer: 'test', subject: 'service' }, scopeId: 's', runId: 'r', expectedRevision: 4, now: Date.now(), identities: [identity] }); }
  finally { store.close(); }
  const { TaskStartApplication } = await import('#engine/index.js'), { ErrorRegistry } = await import('#platform/index.js');
  const open = vi.spyOn(TaskStartApplication.prototype, 'open').mockRejectedValue(ErrorRegistry.createError('HUB_SKILL_FILES_UNAVAILABLE'));
  let refused: unknown;
  try { refused = await executeConfiguredTask(project, identity, options).then(() => null, (error: unknown) => error); } finally { open.mockRestore(); }
  expect(refused).toMatchObject({ code: 'HUB_SKILL_FILES_UNAVAILABLE' });
  const inspected = await inspectRun(project, query, options);
  expect(inspected.run?.tasks[0]).toMatchObject({ phase: 'failed', unreconciledExitDeadline: expect.any(Number) });
  for (const locale of ['en', 'tr'] as const) {
    // The recorded refusal is shown later by `run inspect` without the Run's state: it must not carry the repeat clause either.
    expect.soft(renderRunInspect(inspected, locale, false)).not.toMatch(locale === 'en' ? /start a new Run/u : /yeni bir iş başlatın/u);
    const shown = (refused as { localize(locale: string): { message: string; suggestion?: string } }).localize(locale), text = `${shown.message} ${shown.suggestion ?? ''}`;
    expect.soft(text).toContain('SKILL.md');
    expect.soft(text).not.toMatch(locale === 'en' ? /start a new Run/u : /yeni bir iş başlatın/u);
    expect.soft(text).toContain(reconcileStep[locale]);
  }
}

async function verifyParkJournal(mode: 'journal-rejected' | 'journal-ordinary' | 'journal-unreadable') {
  const rejected = mode !== 'journal-ordinary', readable = mode !== 'journal-unreadable';
  const { project, options, policy, snapshot, query, deadline } = await exitRun(rejected);
  const before = await inspectRun(project, query, options), persisted = await snapshot();
  expect(before.run).toMatchObject({ revision: rejected ? 4 : 3, state: { kind: 'running' }, tasks: [
    rejected ? { id: 't', phase: 'failed', unreconciledExitDeadline: deadline } : { id: 't', phase: 'accepted' },
    { id: 'unbound', phase: 'pending' },
  ] });
  // The independent task cannot reserve and the service has lost permission to park the Run.
  await policy(true, true, readable, false);
  const controller = new AbortController(), codes: string[] = [], lines: string[] = [];
  const admission = vi.fn(async () => { throw new Error('Unexpected execution'); });
  const loop = await prepareConfiguredRunRuntime(project, { onError(affected, error, reconcile) {
    codes.push(error.code);
    if (error.code !== 'RUN_PROGRESSION_PARK_UNAVAILABLE') return;
    for (const locale of ['en', 'tr'] as const) lines.push(runProgressionErrorText(affected, error, locale, reconcile));
    controller.abort();
  } }, admission, options);
  const running = loop.run(controller.signal);
  try { await expect.poll(() => lines.length, { timeout: hostBound(5000) }).toBe(readable ? 2 : 4); }
  finally { controller.abort(); await running; }
  // In-flight deadline checks can also report denied inspection while the turn is open.
  expect(codes.filter(code => code === 'POLICY_DENIED').length).toBeGreaterThanOrEqual(readable ? 3 : 2);
  expect(codes.filter(code => code !== 'POLICY_DENIED')).toEqual(Array(readable ? 1 : 2).fill('RUN_PROGRESSION_PARK_UNAVAILABLE'));
  expect(admission).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(persisted);
  for (const [index, line] of lines.entries()) {
    const locale = index % 2 === 0 ? 'en' : 'tr', again = locale === 'en' ? 'cancel this Run and propose it again' : 'bu işi iptal edip yeniden önerin';
    expect(line).toContain('s/r:');
    expect(line).toContain('RUN_PROGRESSION_PARK_UNAVAILABLE');
    if (rejected) {
      const warning = locale === 'en' ? 'Do not rerun' : 'Yeniden çalıştırmayın';
      expect(renderRunInspect(before, locale, false)).toContain(warning);
      if (readable) expect.soft(line).toContain(warning);
      else {
        expect.soft(line).toContain('deckent run inspect');
        expect.soft(line).not.toContain(warning);
      }
      expect.soft(line).not.toMatch(/propose|ask .*again|yeniden öner|yeniden iste/iu);
    } else expect(line).toContain(again);
  }
}

async function verifyLateExit(mode: LateExit) {
  const { project, options, command, reopen, claim, result, receipt, policy } =
    await fixture(mode === 'plain' ? 0 : 1, [0], 'APPROVAL_EXPIRED', false, false,
      mode === 'plain' ? undefined : mode === 'forged' ? 'forged' : 'verified', true, mode);
  const { identity } = command;
  const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
  const advance = () => advanceConfiguredRun(project, query, new AbortController().signal, options, async () => { throw new Error('Unexpected launch'); });
  const inspect = () => inspectRun(project, query, options);
  const monitor = () => inspectMonitor(project, options);
  const store = await reopen(), clock = vi.spyOn(Date, 'now');
  try {
    await advance();
    const deadline = (await store.loadBoundDispatch(identity))!.exitEvidenceWait!.deadline;
    clock.mockReturnValue(deadline);
    await advance();
    const parked = (await store.loadRun('s', 'r'))!, decision = parked.progress[0]!.decision!;
    expect(parked).toMatchObject({ revision: 3, progress: [{ phase: 'awaiting-decision', decision: { exitEvidenceDeadline: deadline } }] });
    const evaluate = () => evaluateConfiguredTask(project, { ...command, expectedRevision: 3 }, options);
    if (mode === 'reject' || mode === 'close') {
      const { runControlActions, runParkText, runCompletionText, runDetailLines } = await import('#surfaces/core/terminal-work/index.js');
      const { workSurfaceLabels } = await import('#surfaces/core/work-labels/index.js');
      const witness = vi.spyOn(await import('#adapters/index.js'), 'attestLocalInteractiveTerminal').mockResolvedValue(true);
      try {
        for (const action of (mode === 'reject' ? ['reject', 'close'] : ['close'])) {
          const expectedRevision = action === 'close' && mode === 'reject' ? 4 : 3;
          await applyConfiguredRunLifecycle(project, { ...query, commandId: action, action, expectedRevision,
            ...(action === 'reject' ? { taskId: identity.taskId } : {}) }, options);
          const data = await inspect(), run = data.run!, rejected = action === 'reject';
          expect(run).toMatchObject({ revision: expectedRevision + 1, tasks: [{ phase: 'failed', unreconciledExitDeadline: deadline }],
            state: rejected ? { kind: 'parked', reason: 'dependency-failed' } : { kind: 'terminal', outcome: 'failed', reason: 'operator-close' } });
          expect(runControlActions(run).includes('close')).toBe(rejected);
          for (const locale of ['en', 'tr'] as const) {
            const labels = workSurfaceLabels(locale), cli = renderRunInspect(data, locale, false);
            const terminal = rejected ? runParkText(run, labels.jobs!)! : runCompletionText(run, labels.jobs!);
            for (const text of [cli, terminal, runDetailLines(run, labels).flatMap(row => row.spans.map(span => span.text)).join(' ')]) {
              expect.soft(text).toContain(locale === 'en' ? 'target system' : 'hedef sistem');
              expect.soft(text).toContain(new Date(deadline).toISOString());
              expect.soft(text).toContain(locale === 'en' ? 'Do not rerun' : 'Yeniden çalıştırmayın');
              expect.soft(text).not.toMatch(/ask for the work again|işi yeniden iste/u);
            }
            if (rejected) {
              expect.soft(cli).toContain('deckent run close --scope s --id r');
              expect.soft(terminal).toContain('/runs');
            } else expect.soft(cli).not.toContain('deckent run close');
          }
        }
      } finally { witness.mockRestore(); }
      return;
    }
    if (mode === 'expired') {
      clock.mockReturnValue(decision.deadline);
      await advanceConfiguredRunLifecycle(project, query, options);
      const final = await inspect(), snapshot = await monitor(), surface = await loadMonitorSurface();
      expect(final.run).toMatchObject({ state: { kind: 'terminal', reason: 'park-timeout' }, tasks: [{ phase: 'failed' }] });
      expect.soft(snapshot.installs[0]?.runs[0]?.tasks[0]?.exitEvidence).toEqual({ state: 'reconciliation-required', deadline });
      for (const locale of ['en', 'tr'] as const) {
        const text = surface.renderMonitorText(snapshot, { locale, width: 220, ascii: false });
        for (const line of [renderRunInspect(final, locale, false), text]) {
          expect.soft(line).toContain(locale === 'en' ? 'target system' : 'hedef sistem');
          expect.soft(line).toContain(new Date(deadline).toISOString());
        }
      }
      await store.retainDispatchOutput(claim, receipt);
      await store.finishDispatch(claim, result);
      await expect(evaluateConfiguredTask(project, { ...command, expectedRevision: 4 }, options)).rejects.toThrow();
      expect.soft(renderRunInspect(await inspect(), 'en', false)).toContain('target system');
      return;
    }
    if (mode !== 'missing') await store.retainDispatchOutput(claim, receipt);
    await store.finishDispatch(claim, result);
    expect((await store.loadBoundDispatch(identity))?.terminal).toEqual(result);
    if (mode === 'late') {
      clock.mockReturnValue(decision.deadline - 1);
      await policy(false);
      await expect(evaluate()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      await policy(true);
      const first = await evaluate();
      expect(first.evaluation.run).toMatchObject({ revision: 4, state: { reason: 'worker-approval-expired' },
        tasks: [{ phase: 'pending' }], workerApprovalWaits: [{ attemptId: 'a', status: 'awaiting-decision', deadline: decision.deadline }] });
      expect(first.evaluation.run.tasks[0]?.decision).toBeUndefined();
      expect((await evaluate()).evaluation.run).toEqual(first.evaluation.run);
      expect(await store.hasTaskEvaluation(identity, 1)).toBe(true);
      expect((await store.loadRun('s', 'r'))?.bindings).toEqual([]);
    } else {
      if (mode === 'forged') await expect(evaluate()).rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
      else if (mode === 'partial') await expect(evaluate()).rejects.toMatchObject({ code: 'TASK_EVIDENCE_UNLINKED' });
      else await expect(evaluate()).rejects.toMatchObject({ code: 'TASK_EVALUATION_NOT_READY' });
      expect.soft(await store.loadRun('s', 'r')).toEqual(parked);
      expect.soft(await store.loadRunReceipt('s', command.commandId)).toBeNull();
      expect.soft(await store.hasTaskEvaluation(identity, 1)).toBe(false);
    }
    expect((await store.load('s', 'a'))?.revision).toBe(1);
  } finally { clock.mockRestore(); store.close(); }
}

async function verifyExitScenario(mode: ExitScenario) {
  const { project, options, command, reopen, claim, result, artifactRoot, actor } =
    await fixture(1, [0], 'APPROVAL_EXPIRED', false, false, 'verified', true, mode);
  const { identity } = command;
  const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
  const advance = () => advanceConfiguredRun(project, query, new AbortController().signal, options, async () => { throw new Error('Unexpected launch'); });
  const inspect = () => inspectRun(project, query, options);
  const monitor = () => inspectMonitor(project, options);
  if (mode === 'unsafe') {
    await chmod(artifactRoot, 0o770);
    try {
      await expect.soft(advance()).rejects.toMatchObject({ code: 'MANAGED_FILE_UNSAFE' });
      await expect(evaluateConfiguredTask(project, command, options)).rejects.toMatchObject({ code: 'MANAGED_FILE_UNSAFE' });
    } finally { await chmod(artifactRoot, 0o700); }
    expect((await inspect()).run?.revision).toBe(2);
  } else if (mode === 'race') {
    await advance();
    const store = await reopen();
    try {
      const deadline = (await store.loadBoundDispatch(identity))!.exitEvidenceWait!.deadline;
      // The writer finishes after the read but before the timeout transaction. Neither revision changes.
      await store.finishDispatch(claim, result);
      await expect(store.commitRunLifecycle({ ...query, action: 'park-task', commandId: 'stale-timeout', attemptId: identity.attemptId, taskId: 't', expectedRevision: 2,
        actor: { ...actor, assurance: 'os-user' }, now: deadline, timeoutMs: 1000, exitEvidenceDeadline: deadline, reason: 'evaluation-not-ready' }))
        .rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
      expect(await store.loadRunReceipt('s', 'stale-timeout')).toBeNull();
      // A maintenance read racing enrichment has no authority to evaluate the now-complete result.
      expect(await evaluateConfiguredTask(project, command, options, 'require', 'exit-deadlines')).toBe('waiting');
      expect(await store.hasTaskEvaluation(identity, 1)).toBe(false);
    } finally { store.close(); }
    expect((await advance()).run.state).toMatchObject({ reason: 'worker-approval-expired' });
  } else if (mode === 'lost' || mode === 'no-output') {
    // Missing executor, with or without output, only the observer's exit; a fresh configured turn opens the ledger each time.
    const since = Date.now(), deadline = since + 120_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(since);
    try {
      await advance();
      clock.mockReturnValue(deadline - 1);
      await advance();
      const before = await inspect(), waiting = await monitor();
      expect.soft(before.run).toMatchObject({ revision: 2, exitEvidenceWaits: [{ taskId: 't', attemptId: 'a', since, deadline }] });
      expect.soft(waiting.installs[0]?.runs[0]?.blocker).toMatchObject({ detail: 'worker-exit-details-missing', sinceMs: since, deadlineMs: deadline });
      expect(waiting.installs[0]?.pools[0]).toMatchObject({ inFlight: 1, executing: 0 });
      clock.mockReturnValue(deadline);
      await advance();
      await advance();
      const after = await inspect(), held = await monitor();
      expect.soft(after.run).toMatchObject({ revision: 3, state: { kind: 'parked', reason: 'evaluation-not-ready' },
        tasks: [{ phase: 'awaiting-decision', decision: { reason: 'evaluation-not-ready', exitEvidenceDeadline: deadline } }] });
      expect.soft(held.installs[0]?.runs[0]?.blocker).toMatchObject({ detail: 'worker-exit-reconciliation' });
      expect.soft(held.installs[0]?.runs[0]?.tasks[0]?.evaluation.verdict).toBe('unknown');
      expect.soft(held.installs[0]?.pools[0]).toMatchObject({ inFlight: 0, executing: 0 });
      const surface = await loadMonitorSurface();
      for (const locale of ['en', 'tr'] as const) {
        const text = (snapshot: typeof waiting) => surface.renderMonitorText(snapshot, { locale, width: 220, ascii: false });
        for (const line of [renderRunInspect(before, locale, false), text(waiting)]) {
          expect.soft(line).toContain(locale === 'en' ? 'interruption' : 'kesilme');
          expect.soft(line).toContain(new Date(deadline).toISOString());
        }
        for (const line of [renderRunInspect(after, locale, false), text(held)])
          expect.soft(line).toContain(locale === 'en' ? 'Reconcile' : 'uzlaştır');
      }
      const store = await reopen();
      try {
        expect(await store.hasTaskEvaluation(identity, 1)).toBe(false);
        const parked = await store.loadRun('s', 'r');
        expect.soft(() => resolveTaskDecision(parked, 3, 't', 'accept', deadline, 1000)).toThrow('RUN_DECISION_NOT_READY');
        expect((await store.load('s', 'a'))?.revision).toBe(1);
        expect((await store.loadBoundDispatch(identity))?.terminal?.interrupted).toBeNull();
      } finally { store.close(); }
    } finally { clock.mockRestore(); }
  } else {
    const failureCode = mode === 'legacy' ? 'TASK_EVALUATION_NOT_READY' : 'MANAGED_FILE_UNSAFE';
    await parkConfiguredRunProgression(project, { ...query, commandId: 'old-park', expectedRevision: 2, failureCode }, options);
    const store = await reopen();
    try { await store.finishDispatch(claim, result); } finally { store.close(); }
    await evaluateConfiguredTask(project, { ...command, expectedRevision: 3 }, options);
    const parked = await inspect();
    expect(parked.run).toMatchObject({ state: { reason: 'progression-failed', failureCode }, workerApprovalWaits: [{ status: 'awaiting-decision' }] });
    for (const locale of ['en', 'tr'] as const) {
      const text = renderRunInspect(parked, locale, false);
      if (mode === 'legacy') expect.soft(text).toContain('deckent run resume --scope s --id r');
      else expect(text).not.toContain('deckent run resume');
    }
    if (mode === 'legacy') {
      await applyConfiguredRunLifecycle(project, { ...query, commandId: 'resume', action: 'resume', expectedRevision: 4 }, options);
      expect((await inspect()).run?.state).toMatchObject({ reason: 'worker-approval-expired' });
    }
  }
}

it.skipIf(process.platform !== 'linux')('hides the report during a broken declaration and automatically evaluates it after repair', async () => {
  const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1,
    summary: 'private claim', changedFiles: [], checks: [], openIssues: ['private issue'],
    review: { verdict: 'revise', outputDigest: 'a'.repeat(64), reason: 'private reason' } } };
  const { project, data, options } = await fixture(0, [0], JSON.stringify(report), false, false, undefined, false, 'other');
  const path = join(data, 'policy.json'), policy = JSON.parse(await readFile(path, 'utf8'));
  policy.grants.push({ id: 'set', effect: 'allow', actions: ['set'], scopes: ['s'], principals: policy.grants[0].principals, resource: { kind: 'secret', ids: 'all' } });
  await writeFile(path, JSON.stringify(policy));
  await setProjectSecret(project, 's', 'OWN_KEY', 'synthetic-value', options, { attest: async () => true });
  const read = async () => (await inspectRun(project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, options)).run!;
  const deck = join(project, '.deck');
  await writeFile(deck, 'invalid');
  const controller = new AbortController(), errors: string[] = [];
  const loop = await prepareConfiguredRunRuntime(project, { onError(_query, error) { errors.push(error.code); } },
    async () => { throw new Error('Unexpected execution'); }, options);
  const running = loop.run(controller.signal);
  try {
    await expect.poll(() => errors.length, { timeout: hostBound(5000) }).toBeGreaterThan(2);
    expect(new Set(errors)).toEqual(new Set(['DECK_FILE_INVALID']));
    const blocked = await read();
    expect(blocked).toMatchObject({ workTextHidden: 'deck', state: { kind: 'running' }, tasks: [{ resultBrief: {
      report: { report: { summary: '[REDACTED]', review: { reason: '[REDACTED]' } } } } }] });
    expect(JSON.stringify(blocked)).not.toContain('private ');
    const monitor = (await inspectMonitor(project, options)).installs[0]!;
    expect(monitor.diagnostics).toContain('work-text-hidden:deck');
    expect(JSON.stringify(monitor)).not.toContain('private ');
    await writeFile(deck, 'DECK_FORMAT=1\nOWN_KEY=project\n');
    await expect.poll(async () => (await read()).state.kind, { timeout: hostBound(5000) }).toBe('terminal');
    expect((await read()).tasks[0]!.resultBrief!.report).toEqual(report);
  } finally { controller.abort(); await running; }
}, 30000);

describe.skipIf(process.platform === 'win32')('configured evaluation reply authority', () => {
  it.each(['a', 'a2'])('filters every receipt by producer authority with only %s allowed, through inspect/evaluate/monitor/replay/revoke', async allowed => {
    const f = await fixture(0, [0], 'private first task claim', true, true);
    const first = await evaluateConfiguredTask(f.project, f.command, f.options);
    const identity = { ...f.command.identity, taskId: 't2', attemptId: 'a2' };
    const store = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' },
      { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
    try {
      await store.reserveRunTasks({ commandId: 'reserve-second', actor: { id: 'fixture', issuer: 'test', subject: 'service' },
        scopeId: 's', runId: 'r', expectedRevision: first.evaluation.run.revision, now: 0, identities: [identity] });
      const claim = { owner: 'fixture-worker', request: { protocolVersion: 1 as const, identity, workspace: '/private/workspace', argv: ['private-task-command'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
      const artifacts = new FileArtifactStore({ root: join(f.data, 'artifacts'), maxBytes: 65536 });
      const output = await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: 'private second task claim', stderr: '' })));
      await store.retainDispatchOutput(claim, output);
      await store.finishDispatch(claim, { handle: 'fixture-second', exitCode: 0, interrupted: false });
    } finally { store.close(); }
    const command = { ...f.command, identity, commandId: 'evaluation-second', expectedRevision: first.evaluation.run.revision + 2 };
    // The first evaluation now exercises a new write with mixed output authority; repeats exercise receipt replay.
    const receipts = [f.command.identity, identity].map((producer, index) => ({ producer,
      commit: (index ? 'b' : 'a').repeat(40), targetRef: `refs/heads/private-${index ? 'second' : 'first'}`,
      delivery: `delivery-${index ? 'second' : 'first'}`, adoption: `adoption-${index ? 'second' : 'first'}`, integration: `integration-${index ? 'second' : 'first'}` }));
    const writer = new DatabaseSync(f.path);
    try {
      for (const value of receipts) {
        writer.prepare('INSERT INTO workspace_integrations(scope_id,command_id,intent,manifest) VALUES(?,?,?,?)').run('s', value.integration,
          JSON.stringify({ command: { identity: value.producer } }), 'retained-manifest');
        writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,?)').run('s', value.delivery,
          JSON.stringify({ command: { identity: value.producer }, plan: { commit: value.commit, ref: value.targetRef } }), 1);
        writer.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,\'pre-v58\',?,?,?,?,?)').run('s', value.adoption, value.targetRef, 1, 'adopt',
          JSON.stringify({ command: { identity: value.producer }, targetRef: value.targetRef, toCommit: value.commit }), 1);
      }
      writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,?)').run('s', 'unattributed-secret',
        JSON.stringify({ command: { identity: { scopeId: 's', runId: 'r' } }, plan: { commit: 'f'.repeat(40), ref: 'refs/heads/unattributed-secret' } }), 1);
    } finally { writer.close(); }
    const setPolicy = async (ids: readonly string[] | boolean) => {
      await f.policy(true, ids);
      const path = join(f.data, 'policy.json'), document = JSON.parse(await readFile(path, 'utf8'));
      document.grants.push({ id: 'monitor-scope', effect: 'allow', actions: ['inspect'], scopes: ['s'],
        principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], resource: { kind: 'scope', ids: ['s'] } });
      await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    };
    const assertHidden = (value: unknown, denied: typeof receipts[number]) => {
      const json = JSON.stringify(value);
      for (const secret of [denied.commit, denied.targetRef, denied.delivery, denied.adoption, denied.integration,
        'unattributed-secret', 'f'.repeat(40)]) expect(json).not.toContain(secret);
    };
    await setPolicy([allowed]);
    const visible = receipts.find(value => value.producer.attemptId === allowed)!, hidden = receipts.find(value => value !== visible)!;
    const runtime = createConfiguredRuntimeOperations(f.project, f.options);
    const result = await evaluateTask(f.project, command, f.options);
    const before = await f.snapshot();
    for (const value of [result, await evaluateTask(f.project, command, f.options), await runtime.evaluateTask(command),
      await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options), await inspectMonitor(f.project, f.options)]) {
      assertHidden(value, hidden);
      expect(JSON.stringify(value)).toContain(visible.adoption);
      expect(JSON.stringify(value)).toContain(visible.delivery);
      expect(JSON.stringify(value)).toContain(visible.integration);
    }
    expect(result.evaluation.run.tasks.find(task => task.id === 'unbound')!.resultBrief).toMatchObject({ runDelivery: null });
    expect(result.evaluation.run.tasks.find(task => task.id === 'unbound')!.resultBrief).not.toHaveProperty('deliveryOutlook');
    expect(result.evaluation.run.tasks.find(task => task.id === hidden.producer.taskId)).not.toHaveProperty('resultBrief');
    // Revocation must filter an already produced result and its delivery summary, without rewriting the receipt.
    await setPolicy(false);
    for (const value of [await evaluateTask(f.project, command, f.options), await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options),
      await inspectMonitor(f.project, f.options)]) { assertHidden(value, hidden); assertHidden(value, visible); }
    expect(await f.snapshot()).toEqual(before);
    // Replay of an earlier Run snapshot must not acquire a later producer's delivery.
    await setPolicy(true);
    const earlier = await evaluateTask(f.project, f.command, f.options);
    for (const value of receipts) assertHidden(earlier, value);
    expect(earlier.evaluation.run.revision).toBe(first.evaluation.run.revision);
  });
  it('all surfaces require inspection before the first write and after revocation, with unchanged durable state', async () => {
    const f = await fixture(0, [0], 'private first task claim', true);
    const runtime = createConfiguredRuntimeOperations(f.project, f.options);
    const server = createMcpServer(runtime, { maxConcurrentCalls: 2, responseMaxBytes: 65536 }, 'en');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'evaluation-authority', version: '1' });
    const calls = [() => evaluateTask(f.project, f.command, f.options), () => runtime.evaluateTask(f.command),
      async () => {
        let stdout = '', stderr = '';
        const exit = await main(['task', 'evaluate', '--scope', 's', '--run', 'r', '--task', 't', '--attempt', 'a',
          '--generation', '1', '--layout-revision', f.command.identity.layoutRevision, '--command-id', f.command.commandId,
          '--expected-revision', String(f.command.expectedRevision), '--json'],
        { stdout: { write(value: string) { stdout += value; } }, stderr: { write(value: string) { stderr += value; } },
          evaluateTask: (_root, command) => evaluateTask(f.project, command, f.options) });
        if (exit !== 0) { expect(stdout).toBe(''); expect(stderr).toContain('POLICY_DENIED'); throw { code: 'POLICY_DENIED' }; }
        return JSON.parse(stdout);
      }, async () => {
        const response = await client.callTool({ name: 'evaluate_task', arguments: f.command });
        if (response.isError) { expect(JSON.stringify(response)).toContain('POLICY_DENIED');
          expect(response.structuredContent).toBeUndefined(); expect(JSON.stringify(response)).not.toContain('private first task claim');
          throw { code: 'POLICY_DENIED' }; }
        return response.structuredContent;
      }];
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      const before = await f.snapshot();
      await f.policy(true, true, false); // Evaluate is granted; deny the same command solely at Run inspection.
      for (const call of calls) { await expect(call()).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(await f.snapshot()).toEqual(before); }
      await f.policy(true);
      const accepted = await calls[0]!();
      for (const call of calls) expect(expectRecordedEvaluation(await call() as Awaited<ReturnType<typeof evaluateTask>>)).toEqual(expectRecordedEvaluation(accepted));
      const after = await f.snapshot();
      expect(after.receipt).not.toBeNull(); expect(after.run!.progress[0]!.phase).toBe('accepted');
      await f.policy(true, true, false);
      for (const call of calls) { await expect(call()).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(await f.snapshot()).toEqual(after); }
    } finally { await client.close(); await server.close(); }
  });
  it('omits a nonempty delivery receipt and outlook when output authority is revoked, including the preprojected brief', async () => {
    const f = await fixture(0), accepted = await evaluateConfiguredTask(f.project, f.command, f.options);
    const delivery = { state: 'delivered', commit: 'c'.repeat(40), commandId: 'private-delivery', targetRef: 'refs/heads/private-target' };
    const writer = new DatabaseSync(f.path);
    try { writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,?)').run('s', delivery.commandId,
      JSON.stringify({ schemaVersion: 1, command: { identity: f.command.identity }, plan: { commit: delivery.commit, ref: delivery.targetRef } }), 1); }
    finally { writer.close(); }
    const inspected = await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
    expect(inspected.run!.tasks[0]!.resultBrief).toMatchObject({ runDelivery: { ...delivery, receipts: [delivery] } });
    const before = await f.snapshot();
    await f.policy(true, false);
    const hidden = await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
    const replay = await evaluateConfiguredTask(f.project, f.command, f.options);
    for (const view of [hidden.run!, replay.evaluation.run]) {
      expect(view.tasks[0]).not.toHaveProperty('resultBrief');
      expect(JSON.stringify(view)).not.toContain(delivery.commandId); expect(JSON.stringify(view)).not.toContain(delivery.targetRef);
    }
    expect(replay.evaluation.run.revision).toBe(accepted.evaluation.run.revision);
    expect(await f.snapshot()).toEqual(before);
  });
});
describe.skipIf(process.platform === 'win32')('configured task evaluation', () => {
  it('returns both Tasks exactly as inspection including resultBrief, and replays the earlier revision', async () => {
    const report = (summary: string) => ({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported',
      report: { schemaVersion: 1, summary, changedFiles: [], checks: [], openIssues: [] } });
    const f = await fixture(0, [0], JSON.stringify(report('private first task claim')), true);
    const first = await evaluateConfiguredTask(f.project, f.command, f.options);
    expect(first.evaluation.run.tasks).toEqual((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.tasks);
    const identity = { ...f.command.identity, taskId: 't2', attemptId: 'a2' };
    const opened = await openConfiguredAttemptStore(f.project, f.options); opened.store.close();
    const store = await openSqliteAttemptStore(opened.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' },
      { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
    try {
      await store.reserveRunTasks({ commandId: 'reserve-second', actor: { id: 'fixture', issuer: 'test', subject: 'service' },
        scopeId: 's', runId: 'r', expectedRevision: first.evaluation.run.revision, now: 0, identities: [identity] });
      const claim = { owner: 'fixture-worker', request: { protocolVersion: 1 as const, identity, workspace: '/private/workspace', argv: ['private-task-command'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
      const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(opened.layout, 'artifacts'), maxBytes: 65536 });
      const output = await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: JSON.stringify(report('private second task claim')), stderr: '' })));
      await store.retainDispatchOutput(claim, output); await store.finishDispatch(claim, { handle: 'fixture-second', exitCode: 0, interrupted: false });
    } finally { store.close(); }
    const secondCommand = { ...f.command, commandId: 'evaluation-second', identity, expectedRevision: first.evaluation.run.revision + 2 };
    const second = await evaluateConfiguredTask(f.project, secondCommand, f.options);
    const inspected = await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
    expect(second.evaluation.run.tasks).toEqual(inspected.run!.tasks);
    const { pool, costReport, deliveryStatus, ...inspectedRun } = inspected.run!; void pool;
    expect(deliveryStatus).toBe('none');
    expect(second.evaluation.run).not.toHaveProperty('deliveryStatus');
    expect(expectRecordedEvaluation(second).evaluation.run).toEqual(inspectedRun);
    expect(second.evaluation.run.tasks.map(task => task.resultBrief)).toEqual(['a', 'a2'].map((attemptId, index) => ({
      schemaVersion: 1, attemptId, claimLabel: 'CLAIM', report: report(index ? 'private second task claim' : 'private first task claim'),
      evaluation: { verdict: 'accepted' }, openIssues: [], runDelivery: null, deliveryOutlook: 'none',
    })));
    expect(second.evaluation.run.tasks.map(task => task.acceptance!.evaluationId)).toEqual(['evaluation', 'evaluation-second']);
    expect(costReport).toMatchObject({ runRevision: second.evaluation.run.revision, withheld: 0,
      attempts: [{ identity: f.command.identity, acceptance: second.evaluation.run.tasks[0]!.acceptance },
        { identity, acceptance: second.evaluation.run.tasks[1]!.acceptance }],
      summary: { acceptedTasks: 2, measuredApiUsdNanos: null, measuredCpuSeconds: null } });
    expect(expectRecordedEvaluation(await evaluateConfiguredTask(f.project, secondCommand, f.options))).toEqual(expectRecordedEvaluation(second));
    expect(expectRecordedEvaluation(await evaluateConfiguredTask(f.project, f.command, f.options))).toEqual(expectRecordedEvaluation(first));
    expect(first.evaluation.run.tasks[1]!.acceptance!.evaluationId).toBeNull();
    await f.policy(true, ['a2']);
    const restricted = await evaluateConfiguredTask(f.project, secondCommand, f.options);
    const restrictedInspect = (await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!;
    expect(restricted.evaluation.run.tasks).toEqual(restrictedInspect.tasks);
    expect(restrictedInspect.deliveryStatus).toBe('not-visible');
    expectRecordedEvaluation(restricted);
    expect(restricted.evaluation.run.tasks[0]).not.toHaveProperty('resultBrief');
    expect(restrictedInspect.costReport).toMatchObject({ withheld: 1, attempts: [{ identity }],
      summary: { acceptedTasks: 1, measuredApiUsdNanos: null, measuredCpuSeconds: null, sampledCpuSecondsPerAcceptedTask: null } });
    expect(restricted.evaluation.run.tasks[1]!.resultBrief!.report).toEqual(report('private second task claim'));
    expect(restricted.evaluation.run.tasks[1]!.resultBrief).not.toHaveProperty('deliveryOutlook');
    expect(JSON.stringify(restricted)).not.toContain('private first task claim');
    await f.policy(true, true, false);
    await expect(evaluateConfiguredTask(f.project, secondCommand, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await f.policy(true, ['a']);
    const hidden = await evaluateConfiguredTask(f.project, secondCommand, f.options);
    expect(hidden.evaluation.run.tasks[1]).not.toHaveProperty('resultBrief');
    expect(JSON.stringify(hidden)).not.toContain('private second task claim');
    const runtime = createConfiguredRuntimeOperations(f.project, f.options);
    expect(expectRecordedEvaluation(await runtime.evaluateTask(secondCommand))).toEqual(expectRecordedEvaluation(hidden));
    expect(expectRecordedEvaluation(await evaluateTask(f.project, secondCommand, f.options))).toEqual(expectRecordedEvaluation(hidden));
    let cliText = '';
    expect(await main(['task', 'evaluate', '--scope', 's', '--run', 'r', '--task', 't2', '--attempt', 'a2',
      '--generation', '1', '--layout-revision', identity.layoutRevision, '--command-id', secondCommand.commandId,
      '--expected-revision', String(secondCommand.expectedRevision), '--json'],
    { stdout: { write(value: string) { cliText += value; } }, evaluateTask: (_root, command) => evaluateTask(f.project, command, f.options) })).toBe(0);
    expect(expectRecordedEvaluation(JSON.parse(cliText))).toEqual(expectRecordedEvaluation(hidden));
    const server = createMcpServer(runtime, { maxConcurrentCalls: 2, responseMaxBytes: 65536 }, 'en');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'evaluation-security', version: '1' });
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      const response = await client.callTool({ name: 'evaluate_task', arguments: secondCommand });
      expect(response.isError).not.toBe(true); expect(expectRecordedEvaluation(response.structuredContent as typeof hidden)).toEqual(expectRecordedEvaluation(hidden));
      expect(JSON.stringify(response)).not.toContain('private second task claim');
      await f.policy(true, true, false);
      const denied = await client.callTool({ name: 'evaluate_task', arguments: secondCommand });
      expect(denied.isError).toBe(true); expect(JSON.stringify(denied)).toContain('POLICY_DENIED');
      expect(JSON.stringify(denied)).not.toContain('private second task claim');
      await expect(runtime.evaluateTask(secondCommand)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      await expect(evaluateTask(f.project, secondCommand, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      cliText = ''; let errorText = '';
      expect(await main(['task', 'evaluate', '--scope', 's', '--run', 'r', '--task', 't2', '--attempt', 'a2',
        '--generation', '1', '--layout-revision', identity.layoutRevision, '--command-id', secondCommand.commandId,
        '--expected-revision', String(secondCommand.expectedRevision), '--json'],
      { stdout: { write(value: string) { cliText += value; } }, stderr: { write(value: string) { errorText += value; } },
        evaluateTask: (_root, command) => evaluateTask(f.project, command, f.options) })).not.toBe(0);
      expect(cliText).toBe(''); expect(errorText).toContain('POLICY_DENIED');
    } finally { await client.close(); await server.close(); }

  });
  it.each([[0, 'accepted', [0], null], [7, 'failed', [0], null], [7, 'accepted', [7], null],
    ...([...lateExits, 'hung', 'journal-rejected', 'journal-ordinary', 'journal-unreadable', 'repeat-rejected', 'repeat-ordinary', 'repeat-unreadable', 'launch-rejected'] as const)
      .map(mode => [mode === 'plain' || /^(journal|repeat|launch)-/u.test(mode) ? 0 : 1, mode, [0], mode] as const)] as const)(
    'derives exit %s from the pinned evaluator and projects %s for accepted codes %j', async (exitCode, phase, acceptedExitCodes, scenario) => {
    if (scenario === 'journal-rejected' || scenario === 'journal-ordinary' || scenario === 'journal-unreadable') return verifyParkJournal(scenario);
    if (scenario === 'repeat-rejected' || scenario === 'repeat-ordinary' || scenario === 'repeat-unreadable') return verifyRepeatAdvice(scenario);
    if (scenario === 'launch-rejected') return verifyLaunchAdvice();
    if (scenario) return scenario === 'hung' ? verifyHungExit() : verifyLateExit(scenario);
    if (exitCode === 0) {
      for (const mode of ['unsafe', 'legacy', 'other', 'lost', 'no-output', 'race'] as const)
        await verifyExitScenario(mode);
      for (const observerFirst of [false, true]) await fixture(1, [0], 'APPROVAL_EXPIRED', false, false, 'verified', observerFirst, true);
      for (const [expiry, observerFirst] of [['verified', false], ['verified', true], ['forged', false], ['forged', true], [undefined, false]] as const) {
        const sample = await fixture(1, [0], 'APPROVAL_EXPIRED', false, false, expiry, observerFirst);
        const evaluate = () => evaluateConfiguredTask(sample.project, sample.command, sample.options);
        if (expiry === 'forged') {
          await expect(evaluate()).rejects.toThrow();
          expect((await sample.snapshot()).receipt).toBeNull();
        } else {
          const first = await evaluate();
          expect(first.evaluation.run.state).toMatchObject({ reason: expiry ? 'worker-approval-expired' : 'dependency-failed' });
          expect(first.evaluation.run.tasks[0]!.phase).toBe(expiry ? 'pending' : 'failed');
          expect((await evaluate()).evaluation.run).toEqual(first.evaluation.run);
        }
      }
    }
    const f = await fixture(exitCode, [...acceptedExitCodes]); const config = JSON.parse(await readFile(f.configPath, 'utf8')); config.admission = null;
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    const result = await evaluateConfiguredTask(f.project, f.command, f.options);
    expect(result.evaluation.run.tasks[0]!.phase).toBe(phase);
    expect(result.evaluation.run.registryRevision).toBe('fixture-docker-registry');
    expect(JSON.stringify(result)).not.toContain('private-task-command'); expect(JSON.stringify(result)).not.toContain('parameters');
    expect(JSON.stringify(result)).not.toContain('/private/workspace');
  });

});
describe.skipIf(process.platform === 'win32')('configured task evaluation', () => {
  it('checks current evaluate policy before mutation and replay while ignoring changed admission registry', async () => {
    const f = await fixture(0); const beforeStore = await openSqliteAttemptStore(f.path,
      { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
    const before = await beforeStore.loadRun('s', 'r'); beforeStore.close();
    await f.policy(false); await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const deniedStore = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 20, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
    expect(await deniedStore.loadRun('s', 'r')).toEqual(before); deniedStore.close();
    await f.policy(true); const config = JSON.parse(await readFile(f.configPath, 'utf8'));
    config.admission.registry.revision = 'current-registry-changed'; config.admission.registry.evaluators[0].implementation.version = 99;
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    const first = await evaluateConfiguredTask(f.project, f.command, f.options); expect(first.evaluation.run.tasks[0]!.phase).toBe('accepted');
    expect(expectRecordedEvaluation(await evaluateConfiguredTask(f.project, f.command, f.options))).toEqual(expectRecordedEvaluation(first));
    await f.policy(false); await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  });
  it.each([false, 'require-approval'] as const)('requires Run inspect %s before mutation and replay, preserving durable state', async inspect => {
    const f = await fixture(0, [0], 'Private worker claim', true);
    const snapshot = async () => { const store = await openConfiguredAttemptStore(f.project, f.options);
      try { return { run: await store.store.loadRun('s', 'r'), receipt: await store.store.loadRunReceipt('s', f.command.commandId) }; }
      finally { store.store.close(); } };
    const before = await snapshot();
    // Explicit evaluate/read-output grant; only Run inspection is withheld. Keep the same command on denial.
    await f.policy(true, true, inspect);
    const rejection = { code: inspect === false ? 'POLICY_DENIED' : 'POLICY_APPROVAL_UNSUPPORTED' };
    await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject(rejection);
    expect(await snapshot()).toEqual(before);
    await f.policy(true);
    const first = await evaluateConfiguredTask(f.project, f.command, f.options);
    expect(first.evaluation.run.tasks[0]!.phase).toBe('accepted');
    expect(expectRecordedEvaluation(await evaluateConfiguredTask(f.project, f.command, f.options))).toEqual(expectRecordedEvaluation(first));
    const accepted = await snapshot();
    await f.policy(true, true, inspect);
    await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject(rejection);
    expect(await snapshot()).toEqual(accepted);
    await f.policy(false);
    await expect(evaluateConfiguredTask(f.project, f.command, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await snapshot()).toEqual(accepted);
    await f.policy(true, false);
    const replay = await evaluateConfiguredTask(f.project, f.command, f.options);
    expect(replay.evaluation.run.tasks[0]).not.toHaveProperty('resultBrief');
    const opened = await openConfiguredAttemptStore(f.project, f.options);
    const retained = (await opened.store.loadRun('s', 'r'))!; opened.store.close();
    const config = await loadConfig(f.project, { ...f.options, heal: false });
    const briefs = await readMonitorRunResults(config, f.options.env, { scopeId: 's', runId: 'r' }, replay.evaluation.run, async () => false, retained);
    expect(briefs.has('t')).toBe(false);
    expect(JSON.stringify(replay)).not.toContain('Private worker claim');
    expect(replay.evaluation.run.tasks).toEqual((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.tasks);
  });
  it('refuses a foreign retained scope and ignores a future snapshot before any output read', async () => {
    const f = await fixture(0), result = await evaluateConfiguredTask(f.project, f.command, f.options);
    const opened = await openConfiguredAttemptStore(f.project, f.options);
    const snapshot = (await opened.store.loadRun('s', 'r'))!; opened.store.close();
    const config = await loadConfig(f.project, { ...f.options, heal: false });
    const readOutput = async () => { throw new Error('output read before snapshot validation'); };
    await expect(readMonitorRunResults(config, f.options.env, { scopeId: 'foreign', runId: 'r' }, result.evaluation.run, readOutput, snapshot))
      .rejects.toMatchObject({ code: 'ATTEMPT_STORE_OPTIONS' });
    expect(await readMonitorRunResults(config, f.options.env, { scopeId: 's', runId: 'r' },
      { revision: snapshot.revision + 1, layoutRevision: snapshot.identity.layoutRevision }, readOutput, { ...snapshot, revision: snapshot.revision + 1 })).toEqual(new Map());
  });
});


it.skipIf(process.platform === 'win32')('requires POSIX managed storage: shows a sealed final report through configured custody while task acceptance still rejects a failed process', async () => {
  const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1,
    summary: 'All done according to the worker', changedFiles: ['note.txt'], checks: [{ command: 'npm test', outcome: 'passed' }], openIssues: [] } };
  const f = await fixture(7, [0], JSON.stringify(report) + '\n');
  const transcript = await inspectConfiguredWorkerTranscript(f.project, f.command.identity, f.options);
  expect(transcript).toMatchObject({ schemaVersion: 2, finalReport: report });
  const result = await evaluateConfiguredTask(f.project, f.command, f.options);
  expect(result.evaluation.run.tasks[0]!.phase).toBe('failed');
  expect(result.evaluation.run.tasks[0]!.resultBrief).toMatchObject({ report, evaluation: { verdict: 'rejected' } });
  expect(result.evaluation.run.tasks).toEqual((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.tasks);
  await f.policy(false);
  await expect(inspectConfiguredWorkerTranscript(f.project, f.command.identity, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
});

it.skipIf(process.platform === 'win32')('maintenance with no due deadline never opens a writer under another ledger write lock', async () => {
  const f = await fixture(0);
  await evaluateConfiguredTask(f.project, f.command, f.options);
  const writer = new DatabaseSync(f.path); writer.exec('BEGIN IMMEDIATE');
  try { expect(await advanceConfiguredRunLifecycle(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).toBeNull(); }
  finally { writer.exec('ROLLBACK'); writer.close(); }
});
