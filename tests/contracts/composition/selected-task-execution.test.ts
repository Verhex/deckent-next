import { atSameRunObservation, expectRecordedEvaluation } from '../support/run-cost-observation.js';
import { mcpPrincipalRef } from '#domain/index.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRun, executeTask, evaluateTask, inspectRun, reserveRunTasks } from '../../../src/index.js';
import { advanceConfiguredRun } from '../../../src/composition/core/run-progression/index.js';
import { openConfiguredExecution } from '../../../src/composition/core/execution/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { DockerSupervisor, GitWorkspaceBroker } from '#adapters/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { startConfiguredRuntimeService } from '../../../src/index.js';
import { startTestRuntimeService, stopTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';

const exec = promisify(execFile); const roots: string[] = [];
const dockerEnabled = process.platform === 'linux' && !!process.env.DECKENT_TEST_DOCKER_IMAGE;
const imageId = process.env.DECKENT_TEST_DOCKER_IMAGE!;

afterEach(async () => { await stopTestRuntimeServices(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture(execute = true, twoTasks = false, withInputs = false, readOutput = true, fileMode?: 'valid' | 'unsafe') {
  const root = await mkdtemp(join(tmpdir(), 'deckent-selected-task-')); roots.push(root);
  const project = join(root, 'project'); const data = join(root, 'data'); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', project, ...args])).stdout.trim();
  await git('init'); await git('config', 'user.email', 'test@example.invalid'); await git('config', 'user.name', 'Test');
  await writeFile(join(project, 'input'), 'base\n'); await git('add', 'input'); await git('commit', '-m', 'base');
  await writeFile(join(project, 'input'), 'owner-wip\n');
  const registry = fixtureDockerRegistry(['selected']); registry.profiles[0]!.parameters = { ...registry.profiles[0]!.parameters,
    imageId, argv: ['node', '-e', "process.stdout.write(require('node:fs').readFileSync('/workspace/input','utf8'))"] };
  if (withInputs) {
    registry.profiles.push({ ...registry.profiles[0]!, id: 'consumer', parameters: { ...registry.profiles[0]!.parameters,
      argv: ['node', '-e', "const fs=require('node:fs');const p='/deckent/inputs/report';let denied=false;try{fs.writeFileSync(p,'overwrite')}catch(e){denied=e.code==='EROFS'}if(!denied)process.exit(71);process.stdout.write(JSON.parse(fs.readFileSync(p,'utf8')).stdout)"] } });
    registry.kinds.push({ kind: 'consumer', profile: { id: 'consumer', version: 1 } });
  }
  if (fileMode) {
    registry.profiles[0]!.parameters = { ...registry.profiles[0]!.parameters,
      outputFiles: { maxBytes: 128, maxFiles: 1, files: [{ name: 'report', path: 'report.bin', maxBytes: 128 }] },
      argv: ['node', '-e', fileMode === 'valid' ? "require('node:fs').writeFileSync('report.bin',Buffer.from([0,255,10]));process.stdout.write('saved')"
        : "require('node:fs').symlinkSync('/etc/passwd','report.bin');process.stdout.write('saved')"] };
  }
  if (fileMode && withInputs) registry.profiles[1]!.parameters.argv = ['node', '-e',
    "const fs=require('node:fs');const p='/deckent/inputs/report';let denied=false;try{fs.writeFileSync(p,'overwrite')}catch(e){denied=e.code==='EROFS'}if(!denied)process.exit(71);process.stdout.write(fs.readFileSync(p).toString('hex'))"];
  const configPath = join(project, '.deckent/config.json'); const options = { env: { HOME: join(root, 'home') } };
  await writeFile(configPath, JSON.stringify({ layout: { root: data }, artifacts: { maxBytes: 16_777_216 }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry },
    // The reference contract: the worker starts from the detached HEAD (R9n working-tree bases: git-parallel-delivery, terminal-delivery-pty-process).
    execution: { deliveryMode: 'reference', docker: { executable: '/usr/bin/docker', imageId, memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 },
      git: { gitExecutable: '/usr/bin/git', timeoutMs: 10000, outputBytes: 65536 } } }));
  const opened = await openConfiguredAttemptStore(project, options); await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } }); opened.store.close();
  const os = userInfo(); const owner = { issuer: hostname(), subject: String(os.uid) };
  const principals = [owner, mcpPrincipalRef(owner)];
  const policy = async (allowExecute: boolean) => writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: allowExecute ? 'allow' : 'deny', restrictions: [], grants: [
    { id: 'create', effect: 'allow', actions: ['create', 'reserve', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r'] } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    ...(allowExecute ? [{ id: 'execute', effect: 'allow', actions: ['execute', 'evaluate', ...(readOutput ? ['read-output'] : [])], scopes: ['s'], principals, resource: { kind: 'attempt', ids: 'all' } }] : []),
  ] }), { mode: 0o600 });
  await policy(execute);
  const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'selected', dependencies: [], acceptanceCriteria: ['exit'] },
    ...(twoTasks ? [{ id: 't2', kind: withInputs ? 'consumer' : 'selected', dependencies: ['t'], acceptanceCriteria: ['exit'], ...(withInputs ? { inputs: [{ name: 'report', taskId: 't', ...(fileMode ? { output: 'report' } : {}) }] } : {}) }] : [])],
    criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
  const graphPath = join(root, 'graph.json'); await writeFile(graphPath, JSON.stringify(graph));
  const service = await startTestRuntimeService(project, options.env);
  return { root, project, data, configPath, options, graph, graphPath, layout: opened.layout, policy, service };
}

type Identity = { scopeId: string; runId: string; taskId: string; attemptId: string; generation: number; layoutRevision: string };
type PublicMode = 'sdk' | 'mcp' | 'cli';
type PublicResult = Awaited<ReturnType<typeof reserveRunTasks>>;
async function cliCall<T>(f: Awaited<ReturnType<typeof fixture>>, args: readonly string[]) {
  try {
    const result = await exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), ...args],
      { cwd: f.project, env: f.options.env, maxBuffer: 1024 * 1024 });
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; stdout?: string };
    expect(failure.code).toBe(1); expect(failure.stdout).toBe('');
    const result = JSON.parse(failure.stderr!);
    throw Object.assign(new Error(result.code), { code: result.code });
  }
}

async function reserveThroughPublicSurface(mode: PublicMode, f: Awaited<ReturnType<typeof fixture>>) {
  const transport = mode === 'mcp' ? new StdioClientTransport({ command: process.execPath,
    args: [resolve('dist/composition/core/mcp/internal/entry.js'), '--project', f.project], env: f.options.env, stderr: 'pipe' }) : null;
  const client = transport ? new Client({ name: 'selected-task-execution', version: '1' }) : null;
  try {
    if (client) await client.connect(transport!);
    const create = { schemaVersion: 1 as const, commandId: 'create', scopeId: 's', runId: 'r', graph: f.graph };
    const reserve = { schemaVersion: 1 as const, commandId: 'reserve', scopeId: 's', runId: 'r', expectedRevision: 0 };
    const call = async <T>(name: string, args: object): Promise<T> => {
      const result = await client!.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result));
      return result.structuredContent as T;
    };
    if (client) await call('create_run', create);
    else if (mode === 'cli') await cliCall(f, ['run', 'create', '--scope', 's', '--id', 'r', '--command-id', 'create', '--graph', f.graphPath, '--json']);
    else await createRun(f.project, create, f.options);
    const observedBeforeMs = Date.now();
    const first = await (async () => client ? (await call<PublicResult>('reserve_run_tasks', reserve)).reservation
      : mode === 'cli' ? (await cliCall<PublicResult>(f, ['run', 'reserve', '--scope', 's', '--id', 'r', '--command-id', 'reserve', '--expected-revision', '0', '--json'])).reservation
      : (await reserveRunTasks(f.project, reserve, f.options)).reservation)().catch(async (error: unknown) => {
        const observedAfterMs = Date.now();
        const failure = error as { code?: string; params?: Record<string, unknown> };
        const diagnostic = Object.fromEntries(['site', 'reason', 'now', 'eligibilityGapMs', 'readyCount', 'delayedCount']
          .flatMap(key => { const value = failure.params?.[key]; return typeof value === 'string' || typeof value === 'number' ? [[key, value]] : []; }));
        let evidence: unknown;
        try {
          const runtime = await openConfiguredAttemptStore(f.project, f.options);
          try {
            const snapshot = await runtime.store.loadRun('s', 'r');
            const receipt = await runtime.store.loadRunReceipt('s', 'create');
            evidence = { before: receipt && { revision: receipt.snapshot.revision, progress: receipt.snapshot.progress },
              after: snapshot && { revision: snapshot.revision, progress: snapshot.progress } };
          } finally { runtime.store.close(); }
        } catch { evidence = { captureFailed: true }; }
        throw new Error(`FIRST_RESERVATION_FIXTURE_EVIDENCE ${JSON.stringify({ observedBeforeMs, observedAfterMs, code: failure.code, diagnostic, evidence })}`, { cause: error });
      });
    const replay = client ? (await call<PublicResult>('reserve_run_tasks', reserve)).reservation
      : mode === 'cli' ? (await cliCall<PublicResult>(f, ['run', 'reserve', '--scope', 's', '--id', 'r', '--command-id', 'reserve', '--expected-revision', '0', '--json'])).reservation
      : (await reserveRunTasks(f.project, reserve, f.options)).reservation;
    expect(replay.identities).toEqual(first.identities);
    expect(first.identities).toHaveLength(1);
    return { client, transport, mode, identity: first.identities[0] as Identity };
  } catch (error) {
    try { await client?.close(); } finally { await transport?.close(); }
    throw error;
  }
}

describe.skipIf(!dockerEnabled)('selected task execution', () => {
  it.each(['sdk', 'mcp', 'cli'] as const)('executes the pinned profile in a detached Git base through %s, evaluates it, and replays without current execution settings', async mode => {
    const f = await fixture(); const publicSurface = await reserveThroughPublicSurface(mode, f); const identity = publicSurface.identity;
    const runtime = await openConfiguredExecution(f.project, f.project, f.options); let record: Awaited<ReturnType<typeof runtime.store.loadBoundDispatch>> = null;
    let lease: Awaited<ReturnType<typeof runtime.workspaces.openRecorded>> = null;
    const { transport, client } = publicSurface;
    const execute = async () => {
      if (!client && mode === 'cli') return cliCall<Awaited<ReturnType<typeof executeTask>>>(f, ['task', 'execute', '--scope', identity.scopeId, '--run', identity.runId,
        '--task', identity.taskId, '--attempt', identity.attemptId, '--generation', String(identity.generation), '--layout-revision', identity.layoutRevision, '--json']);
      if (!client) return executeTask(f.project, identity, f.options);
      const result = await client.callTool({ name: 'execute_task', arguments: identity });
      if (result.isError) {
        const text = (result.content as { type: string; text?: string }[]).find(value => value.type === 'text')!.text!;
        const code = JSON.parse(text).code; throw Object.assign(new Error(code), { code });
      }
      return result.structuredContent as Awaited<ReturnType<typeof executeTask>>;
    };
    const evaluate = async (command: { schemaVersion: 1; commandId: string; identity: typeof identity; expectedRevision: number }) => {
      if (!client && mode === 'cli') return cliCall<Awaited<ReturnType<typeof evaluateTask>>>(f, ['task', 'evaluate', '--scope', identity.scopeId, '--run', identity.runId,
        '--task', identity.taskId, '--attempt', identity.attemptId, '--generation', String(identity.generation), '--layout-revision', identity.layoutRevision,
        '--command-id', command.commandId, '--expected-revision', String(command.expectedRevision), '--json']);
      if (!client) return evaluateTask(f.project, command, f.options);
      const result = await client.callTool({ name: 'evaluate_task', arguments: command });
      if (result.isError) {
        const text = (result.content as { type: string; text?: string }[]).find(value => value.type === 'text')!.text!;
        const code = JSON.parse(text).code; throw Object.assign(new Error(code), { code });
      }
      return result.structuredContent as Awaited<ReturnType<typeof evaluateTask>>;
    };
    try {
      if (client) {
        expect(JSON.stringify(await client.callTool({ name: 'execute_task', arguments: Object.assign({}, identity, { argv: ['caller'] }) }))).toContain('MCP_INPUT_INVALID');
        expect(JSON.stringify(await client.callTool({ name: 'evaluate_task', arguments: { schemaVersion: 1, commandId: 'evaluate', identity, expectedRevision: 2, verdict: 'accepted' } }))).toContain('MCP_INPUT_INVALID');
      }
      const changed = JSON.parse(await readFile(f.configPath, 'utf8'));
      changed.admission.registry.profiles[0].parameters.argv = ['node', '-e', "process.stdout.write('current-config')"];
      changed.admission.registry.profiles[0].parameters.imageId = 'sha256:' + 'b'.repeat(64);
      changed.execution.docker = { ...changed.execution.docker, imageId: 'sha256:' + 'c'.repeat(64), memoryBytes: 536870912 };
      await writeFile(f.configPath, JSON.stringify(changed)); clearConfigCache();
      const first = await execute();
      expect(first.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, outputRecorded: true });
      expect(await executeTask(f.project, identity, f.options)).toEqual(first);
      const command = { schemaVersion: 1 as const, commandId: 'evaluate', identity, expectedRevision: 2 };
      const evaluated = await evaluate(command);
      expect(evaluated.evaluation.run.tasks[0]!.phase).toBe('accepted');
      expect(await evaluate(command)).toEqual(evaluated);
      // MCP owns a different actor-bound receipt; the OS caller cannot replay that mutation.
      if (client) await expect(evaluateTask(f.project, command, f.options)).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
      else expect(await evaluateTask(f.project, command, f.options)).toEqual(evaluated);
      await expect(evaluate({ ...command, expectedRevision: command.expectedRevision + 1 })).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
      expect(JSON.stringify({ first, evaluated })).not.toContain('argv');
      expect(JSON.stringify({ first, evaluated })).not.toContain('/workspace');
      expect(JSON.stringify({ first, evaluated })).not.toContain('base\\n');
      const store = await openConfiguredAttemptStore(f.project, f.options);
      try { record = (await store.store.loadBoundDispatch(identity))!; } finally { store.store.close(); }
      const output = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', record.output!)));
      expect(output.stdout).toBe('base\n'); expect(output.stdout).not.toContain('owner-wip');
      lease = await runtime.workspaces.openRecorded(identity);
      const replayConfig = JSON.parse(await readFile(f.configPath, 'utf8')); delete replayConfig.execution; await writeFile(f.configPath, JSON.stringify(replayConfig)); clearConfigCache();
      expect(await execute()).toEqual(first);
      await f.policy(false);
      await expect(execute()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    } finally {
      try {
        record ??= await runtime.store.loadBoundDispatch(identity);
        if (record) {
          const supervisor = await DockerSupervisor.restoreProfile(record.profile);
          await supervisor.release(record.request);
        }
      } finally {
        try {
          lease ??= await runtime.workspaces.openRecorded(identity);
          if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
        } finally {
          runtime.store.close();
          await client?.close(); await transport?.close();
        }
      }
    }
  }, 30000);
});

describe.skipIf(!dockerEnabled)('selected task cross-surface and custody', () => {
  it.each([true, false])('shares one accepted Run across compiled CLI and real stdio MCP with exact artifact and receipt identity (read-output=%s)', async readOutput => {
    const f = await fixture(true, false, false, readOutput);
    const publicSurface = await reserveThroughPublicSurface('cli', f); const identity = publicSurface.identity;
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [resolve('dist/composition/core/mcp/internal/entry.js'), '--project', f.project], env: f.options.env, stderr: 'pipe' });
    const client = new Client({ name: 'same-run-cross-surface', version: '1' });
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    let record: Awaited<ReturnType<typeof runtime.store.loadBoundDispatch>> = null;
    let lease: Awaited<ReturnType<typeof runtime.workspaces.openRecorded>> = null;
    try {
      await client.connect(transport);
      const executeResult = await client.callTool({ name: 'execute_task', arguments: identity });
      expect(executeResult.isError).not.toBe(true);
      expect(executeResult.structuredContent).toMatchObject({ execution: { identity, status: 'terminal',
        terminal: { exitCode: 0 }, outputRecorded: true } });
      const command = { schemaVersion: 1, commandId: 'cross-evaluate', identity, expectedRevision: 2 };
      const evaluationResult = await client.callTool({ name: 'evaluate_task', arguments: command });
      expect(evaluationResult.isError).not.toBe(true);
      expect(evaluationResult.structuredContent).toMatchObject({ evaluation: { commandId: 'cross-evaluate',
        run: { scopeId: 's', runId: 'r', tasks: [{ id: 't', phase: 'accepted' }] } } });

      const inspected = await cliCall<Awaited<ReturnType<typeof inspectRun>>>(f,
        ['run', 'inspect', '--scope', 's', '--id', 'r', '--json']);
      // Evaluation and inspection share output-authorized result/delivery observations; inspection also adds pool, costReport and deliveryStatus.
      expect(atSameRunObservation((await client.callTool({ name: 'inspect_run', arguments: { schemaVersion: 1, scopeId: 's', runId: 'r' } })).structuredContent as typeof inspected)).toEqual(atSameRunObservation(inspected));
      const { pool, costReport, deliveryStatus, ...recordedRun } = inspected.run;
      expect(deliveryStatus).toBe(readOutput ? 'none' : 'not-visible');
      expect(pool).toEqual({ poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 },
        effectiveCapacity: { executionSlots: 1, inFlightSlots: 1 }, occupancy: { execution: 0, inFlight: 0 }, drift: [], waiting: [] });
      // The only task carries no work input, so nothing is owed to delivery.
      if (readOutput) expect(recordedRun.tasks.map(task => task.resultBrief?.deliveryOutlook)).toEqual(['none']);
      else for (const task of recordedRun.tasks) expect(task).not.toHaveProperty('resultBrief');
      expect(costReport).toMatchObject({ scopeId: 's', runId: 'r', runRevision: recordedRun.revision, withheld: readOutput ? 0 : 1 });
      expect(recordedRun).toEqual(expectRecordedEvaluation(evaluationResult.structuredContent as Awaited<ReturnType<typeof evaluateTask>>).evaluation.run);
      expect(atSameRunObservation(await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options))).toEqual(atSameRunObservation(inspected));
      type Evaluation = Awaited<ReturnType<typeof evaluateTask>>;
      expect(expectRecordedEvaluation((await client.callTool({ name: 'evaluate_task', arguments: command })).structuredContent as Evaluation)).toEqual(expectRecordedEvaluation(evaluationResult.structuredContent as Evaluation));
      await expect(evaluateTask(f.project, { ...command, schemaVersion: 1 }, f.options)).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
      record = await runtime.store.loadBoundDispatch(identity);
      const output = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', record!.output!)));
      expect(output).toMatchObject({ schemaVersion: 1, identity, completeness: 'complete', stdout: 'base\n' });
      const receipt = await runtime.store.loadRunReceipt('s', 'cross-evaluate');
      expect(receipt?.snapshot.identity).toMatchObject({ scopeId: 's', runId: 'r' });
      expect(JSON.parse(receipt!.command)).toMatchObject({ action: 'apply-task-evaluation', commandId: 'cross-evaluate',
        actor: mcpPrincipalRef({ issuer: hostname(), subject: String(userInfo().uid) }),
        evaluation: { identity }, dispatch: { request: { identity } } });
      lease = await runtime.workspaces.openRecorded(identity);
    } finally {
      try {
        record ??= await runtime.store.loadBoundDispatch(identity);
        if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
      } finally {
        lease ??= await runtime.workspaces.openRecorded(identity);
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
        runtime.store.close(); await client.close().catch(() => undefined); await transport.close().catch(() => undefined);
      }
    }
  }, 30000);

  it('keeps a Run Git base fixed across sequential SDK reservations after source HEAD advances', async () => {
    const f = await fixture(true, true); const publicSurface = await reserveThroughPublicSurface('sdk', f); const firstIdentity = publicSurface.identity;
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    let firstRecord: Awaited<ReturnType<typeof runtime.store.loadBoundDispatch>> = null;
    let secondRecord: Awaited<ReturnType<typeof runtime.store.loadBoundDispatch>> = null;
    let secondIdentity: Identity | null = null;
    const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', f.project, ...args])).stdout.trim();
    try {
      const first = await executeTask(f.project, firstIdentity, f.options);
      expect(first.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, outputRecorded: true });
      const firstEvaluation = await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluate-first', identity: firstIdentity, expectedRevision: 2 }, f.options);
      expect(firstEvaluation.evaluation.run.tasks.find(task => task.id === 't')?.phase).toBe('accepted');
      const firstLease = await runtime.workspaces.openRecorded(firstIdentity);
      const firstBase = firstLease!.baseCommit;
      await git('add', 'input'); await git('commit', '-m', 'owner source update');
      const sourceHead = await git('rev-parse', 'HEAD'); expect(sourceHead).not.toBe(firstBase);
      const beforeReservation = await runtime.store.loadRun('s', 'r');
      const evaluationReceipt = await runtime.store.loadRunReceipt('s', 'evaluate-first');
      expect(beforeReservation?.revision).toBe(firstEvaluation.evaluation.run.revision);
      expect(beforeReservation?.progress).toEqual(evaluationReceipt?.snapshot.progress);
      expect(beforeReservation?.progress.find(task => task.taskId === 't')?.phase).toBe('accepted');
      const observedBeforeMs = Date.now();
      const next = await reserveRunTasks(f.project, { schemaVersion: 1, commandId: 'reserve-second', scopeId: 's', runId: 'r', expectedRevision: firstEvaluation.evaluation.run.revision }, f.options)
        .catch(async (error: unknown) => {
          // Fixture-only evidence. Do not mask the original failure with retry or infer a cause from a later snapshot.
          const afterReservation = await runtime.store.loadRun('s', 'r');
          const policy = await runtime.store.loadRunExecutionPolicy('s', 'r');
          throw new Error(`RESERVATION_FIXTURE_EVIDENCE ${JSON.stringify({ observedBeforeMs, observedAfterMs: Date.now(),
            expectedRevision: firstEvaluation.evaluation.run.revision,
            before: beforeReservation && { revision: beforeReservation.revision, progress: beforeReservation.progress },
            after: afterReservation && { revision: afterReservation.revision, progress: afterReservation.progress }, policy })}`, { cause: error });
        });
      secondIdentity = next.reservation.identities[0]!; expect(secondIdentity.taskId).toBe('t2');
      const second = await executeTask(f.project, secondIdentity, f.options);
      expect(second.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, outputRecorded: true });
      const secondEvaluation = await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluate-second', identity: secondIdentity, expectedRevision: next.reservation.run.revision + 1 }, f.options);
      expect(secondEvaluation.evaluation.run.tasks.find(task => task.id === 't2')?.phase).toBe('accepted');
      const secondLease = await runtime.workspaces.openRecorded(secondIdentity);
      expect(secondLease!.baseCommit).toBe(firstBase);
      const store = await openConfiguredAttemptStore(f.project, f.options);
      try {
        firstRecord = await store.store.loadBoundDispatch(firstIdentity); secondRecord = await store.store.loadBoundDispatch(secondIdentity);
        expect((await store.store.loadRunWorkspaceCustody('s', 'r'))!.baseRevision).toBe(firstBase);
      } finally { store.store.close(); }
      const firstOutput = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', firstRecord!.output!)));
      const secondOutput = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', secondRecord!.output!)));
      expect(firstOutput.stdout).toBe('base\n'); expect(secondOutput.stdout).toBe('base\n');
      expect(secondOutput.stdout).not.toContain('owner-wip');
    } finally {
      for (const [record, identity] of [[firstRecord, firstIdentity], [secondRecord, secondIdentity]] as const) {
        if (record) { const supervisor = await DockerSupervisor.restoreProfile(record.profile); await supervisor.release(record.request); }
        const lease = identity ? await runtime.workspaces.openRecorded(identity) : null;
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
      }
      runtime.store.close(); await publicSurface.client?.close(); await publicSurface.transport?.close();
    }
  }, 30000);

});

describe.skipIf(!dockerEnabled)('configured Run progression', () => {
  it('advances a supported dependency chain through common composition without surface-owned orchestration', async () => {
    const f = await fixture(true, true);
    await createRun(f.project, { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' };
    try {
      const first = await advanceConfiguredRun(f.project, query, new AbortController().signal, f.options);
      expect(first.attempted).toBe(2);
      expect(first.run.tasks.map(task => task.phase)).toEqual(['accepted', 'accepted']);
      const second = await advanceConfiguredRun(f.project, query, new AbortController().signal, f.options);
      expect(second.attempted).toBe(0);
      expect(second.run.tasks.map(task => task.phase)).toEqual(['accepted', 'accepted']);
      const replay = await advanceConfiguredRun(f.project, query, new AbortController().signal, f.options);
      expect(replay.attempted).toBe(0); expect(replay.run.revision).toBe(second.run.revision);
      expect(await readFile(join(f.project, 'input'), 'utf8')).toBe('owner-wip\n');
    } finally {
      const run = await runtime.store.loadRun('s', 'r');
      for (const { identity } of run?.bindings ?? []) {
        const record = await runtime.store.loadBoundDispatch(identity);
        if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
        const lease = await runtime.workspaces.openRecorded(identity);
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
      }
      runtime.store.close();
    }
  }, 30000);

  it.each([false, true])('automatically progresses admitted work after host start (recover unevaluated=%s)', async recover => {
    const f = await fixture(true, true); await stopTestRuntimeService(f.service);
    const config = JSON.parse(await readFile(f.configPath, 'utf8'));
    config.runRuntime = { pollIntervalMs: 20, failureBackoffMs: 50, pageSize: 8 };
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    let host: Awaited<ReturnType<typeof startConfiguredRuntimeService>> | undefined;
    let initialAttempt: string | undefined;
    const failures: string[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>(resolve => { resolveDone = resolve; });
    try {
      if (recover) {
        await createRun(f.project, { schemaVersion: 1, commandId: 'auto-create', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
        const reserved = await reserveRunTasks(f.project, { schemaVersion: 1, commandId: 'before-stop', scopeId: 's', runId: 'r', expectedRevision: 0 }, f.options);
        initialAttempt = reserved.reservation.identities[0]!.attemptId;
        await executeTask(f.project, reserved.reservation.identities[0]!, f.options);
        expect((await runtime.store.loadRun('s', 'r'))!.progress[0]!.phase).toBe('evaluating');
      }
      host = await startConfiguredRuntimeService(f.project, {
        onPage() {}, onError() {},
        onRunProgression(_query, result) { if (result.run.tasks.every(task => task.phase === 'accepted')) resolveDone(); },
        onRunProgressionError(_query, error) { failures.push(error.code); },
      }, f.options);
      if (!recover) await createRun(f.project, { schemaVersion: 1, commandId: 'auto-create', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([done, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(JSON.stringify(failures))), 20000); })]); }
      finally { clearTimeout(timer); }
      expect(failures).toEqual([]);
      const run = (await runtime.store.loadRun('s', 'r'))!;
      expect(run.bindings).toHaveLength(2); expect(run.progress.every(task => task.phase === 'accepted')).toBe(true);
      if (initialAttempt) expect(run.bindings[0]!.identity.attemptId).toBe(initialAttempt);
    } finally {
      if (host) { await host.stop(); await host.done; }
      const run = await runtime.store.loadRun('s', 'r');
      for (const { identity } of run?.bindings ?? []) {
        const record = await runtime.store.loadBoundDispatch(identity);
        if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
        const lease = await runtime.workspaces.openRecorded(identity);
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
      }
      runtime.store.close();
    }
  }, 30000);

  it('checks execute policy before allocating a workspace or dispatching', async () => {
    const f = await fixture(false); const publicSurface = await reserveThroughPublicSurface('sdk', f); const identity = publicSurface.identity;
    await expect(executeTask(f.project, identity, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(stat(productResourcePath(f.layout, 'workspaces'))).rejects.toMatchObject({ code: 'ENOENT' });
    const store = await openConfiguredAttemptStore(f.project, f.options);
    try { expect(await store.store.loadBoundDispatch(identity)).toBeNull(); } finally { store.store.close(); }
    await expect(executeTask(f.project, Object.assign({}, identity, { argv: ['caller'] }))).rejects.toThrow();
    await publicSurface.client?.close(); await publicSurface.transport?.close();
  });
});

describe.skipIf(!dockerEnabled)('accepted dependency inputs', () => {
  it.each([true, false])('binds only explicitly authorized accepted output as a read-only input (permission=%s)', async allowRead => {
    const f = await fixture(true, true, true, allowRead);
    await createRun(f.project, { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    try {
      const work = advanceConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, new AbortController().signal, f.options);
      if (!allowRead) await expect(work).rejects.toMatchObject({ code: 'POLICY_DENIED' });
      else expect((await work).run.tasks.every(task => task.phase === 'accepted')).toBe(true);
      const run = (await runtime.store.loadRun('s', 'r'))!;
      const source = run.bindings.find(binding => binding.identity.taskId === 't')!.identity;
      const target = run.bindings.find(binding => binding.identity.taskId === 't2')!.identity;
      const sourceRecord = (await runtime.store.loadBoundDispatch(source))!;
      const targetRecord = await runtime.store.loadBoundDispatch(target);
      if (!allowRead) expect(targetRecord).toBeNull();
      else {
        const inputs = (targetRecord!.profile.parameters.options as { inputs: Array<{ name: string; sourceAttemptId: string; receipt: unknown; path: string }> }).inputs;
        expect(inputs).toHaveLength(1); expect(inputs[0]).toMatchObject({ name: 'report', sourceAttemptId: source.attemptId, receipt: sourceRecord.output });
        const output = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', targetRecord!.output!)));
        expect(output.stdout).toBe('base\n'); expect(output.stderr).toBe('');
        expect(await readFile(inputs[0]!.path, 'utf8')).not.toBe('overwrite');
        const replay = await executeTask(f.project, target, f.options);
        expect(replay.execution.status).toBe('terminal');
      }
    } finally {
      const run = await runtime.store.loadRun('s', 'r');
      for (const { identity } of run?.bindings ?? []) {
        const record = await runtime.store.loadBoundDispatch(identity);
        if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
        const lease = await runtime.workspaces.openRecorded(identity);
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
      }
      runtime.store.close();
    }
  }, 30000);
});

describe.skipIf(!dockerEnabled)('named output artifact collection', () => {
  it.for(['valid', 'unsafe'] as const)('retains declared files and prevents incomplete acceptance (%s)', { timeout: 30000 }, async (mode, context) => {
    const started = performance.now();
    const timeline: Array<{ phase: string; state: string; at: number; elapsedMs: number }> = [];
    const mark = (phase: string, state: string) => timeline.push({ phase, state, at: Date.now(), elapsedMs: Math.round(performance.now() - started) });
    const step = async <T,>(phase: string, work: () => Promise<T>): Promise<T> => {
      mark(phase, 'begin');
      try { const result = await work(); mark(phase, 'end'); return result; }
      catch (error) { mark(phase, 'error'); throw error; }
    };
    let reported = false;
    const report = () => {
      if (!reported) { reported = true; console.error(`NAMED_OUTPUT_PHASE_EVIDENCE ${JSON.stringify({ mode, timeline })}`); }
    };
    // Report at the timeout itself: afterEach may remove the fixture before onTestFailed runs.
    context.signal.addEventListener('abort', report, { once: true });
    context.onTestFailed(report);
    const allocate = GitWorkspaceBroker.prototype.allocate, execute = DockerSupervisor.prototype.execute, collect = DockerSupervisor.prototype.collectOutputFiles;
    const spies = [
      vi.spyOn(GitWorkspaceBroker.prototype, 'allocate').mockImplementation(function (this: GitWorkspaceBroker, ...args) { return step('workspace.allocate', () => allocate.apply(this, args)); }),
      vi.spyOn(DockerSupervisor.prototype, 'execute').mockImplementation(function (this: DockerSupervisor, ...args) { return step('docker.execute', () => execute.apply(this, args)); }),
      vi.spyOn(DockerSupervisor.prototype, 'collectOutputFiles').mockImplementation(function (this: DockerSupervisor, ...args) { return step('docker.collect', () => collect.apply(this, args)); }),
    ];
    context.onTestFinished(() => { context.signal.removeEventListener('abort', report); for (const spy of spies) spy.mockRestore(); });
    const f = await step('fixture', () => fixture(true, false, false, true, mode));
    const surface = await step('reserve', () => reserveThroughPublicSurface('sdk', f)); const identity = surface.identity;
    const runtime = await step('open', () => openConfiguredExecution(f.project, f.project, f.options));
    try {
      expect((await step('execute', () => executeTask(f.project, identity, f.options))).execution.status).toBe('terminal');
      const record = (await step('dispatch.read', () => runtime.store.loadBoundDispatch(identity)))!;
      const envelope = JSON.parse(new TextDecoder().decode(await step('artifact.envelope', () => runtime.artifacts.read('s', record.output!))));
      expect(envelope.stdout).toBe('saved'); expect(envelope.files).toHaveLength(1);
      if (mode === 'valid') {
        expect(envelope.completeness).toBe('complete');
        expect(envelope.files[0]).toMatchObject({ name: 'report', status: 'collected', receipt: { scopeId: 's', byteLength: 3 } });
        const receipt = envelope.files[0].receipt;
        expect(Buffer.from(await step('artifact.bytes', () => runtime.artifacts.read('s', receipt)))).toEqual(Buffer.from([0, 255, 10]));
        await step('evaluate', async () => evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluate-files', identity, expectedRevision: (await step('run.read', () => runtime.store.loadRun('s', 'r')))!.revision }, f.options));
        expect((await step('run.read', () => runtime.store.loadRun('s', 'r')))!.progress[0]!.phase).toBe('accepted');
        const lease = await step('workspace.open', () => runtime.workspaces.openRecorded(identity));
        await step('workspace.mutate', () => writeFile(join(lease!.workspace, 'report.bin'), 'later change'));
        expect(Buffer.from(await step('artifact.bytes', () => runtime.artifacts.read('s', receipt)))).toEqual(Buffer.from([0, 255, 10]));
      } else {
        expect(envelope.completeness).toBe('partial');
        expect(envelope.files[0]).toEqual({ name: 'report', status: 'unavailable', reason: 'unsafe' });
        await expect(step('evaluate', async () => evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluate-files', identity, expectedRevision: (await step('run.read', () => runtime.store.loadRun('s', 'r')))!.revision }, f.options))).rejects.toThrow();
        expect((await step('run.read', () => runtime.store.loadRun('s', 'r')))!.progress[0]!.phase).not.toBe('accepted');
      }
      const replay = await step('replay', () => executeTask(f.project, identity, f.options));
      expect(replay.execution.status).toBe('terminal');
      expect((await step('dispatch.read', () => runtime.store.loadBoundDispatch(identity)))!.output).toEqual(record.output);
    } finally {
      const record = await step('dispatch.read', () => runtime.store.loadBoundDispatch(identity));
      if (record) await step('docker.release', async () => (await DockerSupervisor.restoreProfile(record.profile)).release(record.request));
      const lease = await step('workspace.open', () => runtime.workspaces.openRecorded(identity));
      if (lease) await step('workspace.release', () => runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit }));
      runtime.store.close();
    }
  });
});

describe.skipIf(!dockerEnabled)('named artifact dependency inputs', () => {
  it.each(['valid', 'missing', 'denied', 'corrupt'] as const)('selects only accepted authorized intact named bytes (%s)', async mode => {
    const f = await fixture(true, true, true, mode !== 'denied', 'valid');
    if (mode === 'missing') f.graph.tasks[1]!.inputs![0]!.output = 'missing';
    await createRun(f.project, { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    try {
      if (mode === 'corrupt') {
        const reserved = await reserveRunTasks(f.project, { schemaVersion: 1, commandId: 'source', scopeId: 's', runId: 'r', expectedRevision: 0 }, f.options);
        const identity = reserved.reservation.identities[0]!;
        await executeTask(f.project, identity, f.options);
        await evaluateTask(f.project, { schemaVersion: 1, commandId: 'source-accepted', identity, expectedRevision: (await runtime.store.loadRun('s', 'r'))!.revision }, f.options);
        const record = (await runtime.store.loadBoundDispatch(identity))!;
        const envelope = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', record.output!)));
        const prepared = await runtime.artifacts.prepareReadOnlyFile('s', envelope.files[0].receipt);
        await writeFile(prepared.path, Buffer.from([1, 255, 10]));
      }
      const work = advanceConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, new AbortController().signal, f.options);
      if (mode === 'valid') expect((await work).run.tasks.every(task => task.phase === 'accepted')).toBe(true);
      else await expect(work).rejects.toThrow();
      const run = (await runtime.store.loadRun('s', 'r'))!;
      expect(run.progress[0]!.phase).toBe('accepted');
      const target = run.bindings.find(binding => binding.identity.taskId === 't2')!.identity;
      const record = await runtime.store.loadBoundDispatch(target);
      if (mode !== 'valid') expect(record).toBeNull();
      else {
        const source = run.bindings.find(binding => binding.identity.taskId === 't')!.identity;
        const sourceRecord = (await runtime.store.loadBoundDispatch(source))!;
        const sourceEnvelope = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', sourceRecord.output!)));
        expect((record!.profile.parameters.options as { inputs: unknown[] }).inputs[0]).toMatchObject({
          name: 'report', output: 'report', sourceAttemptId: source.attemptId, receipt: sourceEnvelope.files[0].receipt });
        const envelope = JSON.parse(new TextDecoder().decode(await runtime.artifacts.read('s', record!.output!)));
        expect(envelope.stdout).toBe('00ff0a');
        expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run.tasks[1]!.inputs)
          .toEqual([{ name: 'report', taskId: 't', output: 'report' }]);
      }
    } finally {
      const run = await runtime.store.loadRun('s', 'r');
      for (const { identity } of run?.bindings ?? []) {
        const record = await runtime.store.loadBoundDispatch(identity);
        if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
        const lease = await runtime.workspaces.openRecorded(identity);
        if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
      }
      runtime.store.close();
    }
  }, 30000);
});

describe.skipIf(!dockerEnabled)('automatic Run rotation', () => {
  it('visits the next paged Run in the same pool before refilling the first Run', async () => {
    const f = await fixture(true, true);
    const policyPath = productResourcePath(f.layout, 'policy');
    const policy = JSON.parse(await readFile(policyPath, 'utf8'));
    policy.grants.find((grant: { resource: { kind: string } }) => grant.resource.kind === 'run').resource.ids = ['r', 'z'];
    await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 });
    await createRun(f.project, { schemaVersion: 1, commandId: 'create-r', scopeId: 's', runId: 'r', graph: f.graph }, f.options);
    await createRun(f.project, { schemaVersion: 1, commandId: 'create-z', scopeId: 's', runId: 'z', graph: { ...f.graph, tasks: [f.graph.tasks[0]!] } }, f.options);
    await stopTestRuntimeService(f.service);
    const config = JSON.parse(await readFile(f.configPath, 'utf8'));
    config.runRuntime = { pollIntervalMs: 10, failureBackoffMs: 100, pageSize: 1, maxReservationsPerTurn: 1 };
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    const runtime = await openConfiguredExecution(f.project, f.project, f.options);
    let host: Awaited<ReturnType<typeof startConfiguredRuntimeService>> | undefined;
    const turns: Array<{ id: string; phases: string[] }> = [], errors: string[] = [];
    const accepted = new Set<string>();
    let finish!: () => void; const done = new Promise<void>(resolve => { finish = resolve; });
    try {
      host = await startConfiguredRuntimeService(f.project, { onPage() {}, onError() {},
        onRunProgression(query, result) {
          turns.push({ id: query.runId, phases: result.run.tasks.map(task => task.phase) });
          // Sol 2277: resolve only after BOTH Runs were observed fully accepted (z may still be settling when r completes).
          if (result.run.tasks.every(task => task.phase === 'accepted')) { accepted.add(query.runId); if (accepted.has('r') && accepted.has('z')) finish(); }
        },
        onRunProgressionError(_query, error) { errors.push(error.code); },
      }, f.options);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([done, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(JSON.stringify({ errors, turns }))), 20000); })]); }
      finally { clearTimeout(timer); }
      expect(errors).toEqual([]);
      // RUN-PROGRESSION-CONCURRENT: Runs of consecutive pages progress concurrently, so the next paged Run (z) is visited before the first
      // Run (r) is refilled to completion; the exact serial phase sequence of the old one-Run-per-poll driver is no longer the contract.
      const firstZ = turns.findIndex(turn => turn.id === 'z'), lastR = turns.findLastIndex(turn => turn.id === 'r');
      expect(firstZ).toBeGreaterThanOrEqual(0); expect(firstZ).toBeLessThan(lastR);
      expect(turns[lastR]!.phases).toEqual(['accepted', 'accepted']);
      expect((await runtime.store.loadRun('s', 'z'))!.progress.map(task => task.phase)).toEqual(['accepted']);
      expect((await runtime.store.loadRun('s', 'r'))!.bindings).toHaveLength(2);
      expect((await runtime.store.loadRun('s', 'z'))!.bindings).toHaveLength(1);
    } finally {
      if (host) { await host.stop(); await host.done; }
      for (const runId of ['r', 'z']) {
        const run = await runtime.store.loadRun('s', runId);
        for (const { identity } of run?.bindings ?? []) {
          const record = await runtime.store.loadBoundDispatch(identity);
          if (record) await (await DockerSupervisor.restoreProfile(record.profile)).release(record.request);
          const lease = await runtime.workspaces.openRecorded(identity);
          if (lease) await runtime.workspaces.release({ schemaVersion: 1, identity: lease.identity, baseCommit: lease.baseCommit });
        }
      }
      runtime.store.close();
    }
  }, 30000);
});
