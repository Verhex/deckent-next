import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { runHostShell, runNodeProcess, DockerSupervisor, createScopedNodeDockerRunner } from '#adapters/index.js';
import { createAttemptMeasurement } from '#engine/index.js';
import { getConfigFieldDefault } from '#platform/index.js';
import * as processRunner from '#adapters/core/process-runner/index.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(code: string) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-scoped-runner-')); roots.push(root);
  return { schemaVersion: 1 as const, requestId: randomUUID(), executable: process.execPath, args: ['-e', code], cwd: root, env: {}, timeoutMs: 5000, outputBytes: 4096 };
}
describe.skipIf(process.platform !== 'linux')('explicit Linux process profile', () => {
  it('uses only explicit environment/cwd and closes stdin; preserves raw invalid UTF8 bytes', async () => {
    const input = await fixture('process.stdin.on("end",()=>{process.stdout.write(Buffer.from([0xc3,0x28]));process.stderr.write(JSON.stringify({leaked:process.env.DECKENT_TEST_PARENT_SECRET??null,explicit:process.env.EXPLICIT,cwd:process.cwd()}))});process.stdin.resume();');
    const before = process.env.DECKENT_TEST_PARENT_SECRET; process.env.DECKENT_TEST_PARENT_SECRET = 'must-not-inherit';
    try {
      const result = await runNodeProcess({ ...input, env: { EXPLICIT: 'allowed' } });
      expect(result).toMatchObject({ started: true, reason: 'exit', exitCode: 0, signal: null, stdoutTruncated: false });
      expect(Buffer.from(result.stdoutBase64, 'base64')).toEqual(Buffer.from([0xc3, 0x28]));
      expect(JSON.parse(Buffer.from(result.stderrBase64, 'base64').toString())).toEqual({ leaked: null, explicit: 'allowed', cwd: input.cwd });
    } finally { if (before === undefined) delete process.env.DECKENT_TEST_PARENT_SECRET; else process.env.DECKENT_TEST_PARENT_SECRET = before; }
  });
  it('distinguishes start failure, nonzero exit, signal, timeout and pre-start cancellation', async () => {
    const input = await fixture('process.exitCode=7');
    expect(await runNodeProcess(input)).toMatchObject({ started: true, reason: 'exit', exitCode: 7, signal: null });
    const measurement = processRunner.createProcessMeasurement({ intervalMs: 20, maxReadBytes: 65536, maxProcesses: 64 });
    const cpu = 'const start=process.cpuUsage();for(;;){const ticks=process.cpuUsage(start);if(ticks.user+ticks.system>=150000)break}setTimeout(()=>{},150)';
    const parent = 'require("node:child_process").spawn(process.execPath,["-e",process.argv[1]],{stdio:"ignore"})';
    const short = processRunner.createProcessMeasurement({ ...getConfigFieldDefault('resourceObservation'), maxProcesses: 64 });
    await runNodeProcess({ ...input, args: ['-e', parent, cpu] }, undefined, undefined, undefined, short);
    expect(short.result()).toMatchObject({ source: 'proc-tree', peakMemoryBytes: null });
    expect(short.result().userCpuUsec! + short.result().systemCpuUsec!).toBeGreaterThanOrEqual(140000);
    expect(await runNodeProcess({ ...input, args: ['-e', parent, cpu] }, undefined, undefined, undefined, measurement))
      .toMatchObject({ started: true, reason: 'exit', exitCode: 0 });
    const receipt = measurement.result();
    expect(receipt).toMatchObject({ schemaVersion: 1, approximate: true, source: 'proc-tree', peakKind: 'sampled' });
    expect(receipt?.userCpuUsec).toBeGreaterThan(0);
    expect(receipt?.peakMemoryBytes).toBeGreaterThan(0);
    if (receipt.tailGapMs !== undefined) expect(receipt.tailGapMs).toBeGreaterThanOrEqual(0);
    expect(short.result().tailGapMs).toBeUndefined();
    // Only one process fits. A multithreaded parent must account for children already waited for.
    const waited = processRunner.createProcessMeasurement({ intervalMs: 30, maxReadBytes: 65536, maxProcesses: 1 });
    const serial = 'const cp=require("node:child_process");for(let i=0;i<3;i++)cp.spawnSync(process.execPath,["-e",process.argv[1]]);setTimeout(()=>{},250)';
    const burned = 'const end=process.cpuUsage().user+80000;while(process.cpuUsage().user<end){}';
    expect((await runNodeProcess({ ...input, args: ['-e', serial, burned] }, undefined, undefined, undefined, waited)).exitCode).toBe(0);
    expect(waited.result().userCpuUsec).toBeGreaterThanOrEqual(200000);
    const fast = createAttemptMeasurement(() => processRunner.createProcessMeasurement({ intervalMs: 60000, maxReadBytes: 65536, maxProcesses: 64 }), () => performance.now());
    const shell = { cwd: input.cwd, measure: fast.observe.shell };
    const output = { stdout: '', stderr: '' };
    expect(await runHostShell({ ...shell, command: `node -e '${burned}'; printf out; printf err >&2; exit 143`,
      onOutput(stream, text) { output[stream] += text; } })).toMatchObject({ status: 'exited', exitCode: 143, signal: null, totalBytes: 6 });
    expect(output).toEqual({ stdout: 'out', stderr: 'err' });
    expect(fast.result().breakdown.tools.userCpuUsec).toBeGreaterThanOrEqual(80000);
    expect(await runHostShell({ ...shell, command: 'kill -TERM $$' })).toMatchObject({ exitCode: null, signal: 'SIGTERM' });
    const toolCancel = new AbortController();
    expect(await runHostShell({ ...shell, command: 'echo ready; exec sleep 30', signal: toolCancel.signal, onOutput() { toolCancel.abort(); } }))
      .toMatchObject({ status: 'cancelled', signal: 'SIGTERM' });
    const sampledTool = () => createAttemptMeasurement(() => processRunner.createProcessMeasurement({ intervalMs: 30, maxReadBytes: 65536, maxProcesses: 64 }), () => performance.now());
    const light = sampledTool(), background = sampledTool();
    const leftover = createAttemptMeasurement(() => processRunner.createProcessMeasurement({ intervalMs: 60000, maxReadBytes: 65536, maxProcesses: 64 }), () => performance.now());
    const [lightResult, backgroundResult, leftoverResult] = await Promise.all([
      runHostShell({ cwd: input.cwd, measure: light.observe.shell, fixedEnv: { NODE_DEBUG: 'child_process' },
        command: 'printf "%s" "$NODE_DEBUG"; exec sleep 0.6' }),
      runHostShell({ cwd: input.cwd, measure: background.observe.shell,
        command: "node -e 'const end=Date.now()+1500;while(Date.now()<end){}' & sleep 0.6" }),
      runHostShell({ cwd: input.cwd, measure: leftover.observe.shell, command: 'sleep 10 & exit 0' }),
    ]);
    expect(leftoverResult.exitCode).toBe(0);
    expect(leftover.result().breakdown.tools.tailGapMs).toBeGreaterThan(0);
    expect.soft(lightResult.output === 'child_process').toBe(true);
    expect.soft(light.result().breakdown.tools.peakMemoryBytes).toBeGreaterThan(0);
    expect.soft(light.result().breakdown.tools.peakMemoryBytes).toBeLessThan(24 * 1024 * 1024);
    expect.soft(backgroundResult.exitCode).toBe(0);
    expect.soft(background.result().breakdown.tools.userCpuUsec).toBeGreaterThan(10000);
    expect.soft(background.result().breakdown.tools.tailGapMs).toBeGreaterThan(0);
    expect.soft(getConfigFieldDefault('resourceObservation')).toMatchObject({ intervalMs: 5000, attemptSampleIntervalMs: 1000, toolFirstSampleMs: 250 });
    expect(fast.result().breakdown.tools).toMatchObject({ commands: 3, unmeasured: 0, peakMemoryBytes: null });
    expect(await runHostShell({ ...shell, command: 'test ! -e /proc/self/fd/6 && true' })).toMatchObject({ exitCode: 0, totalBytes: 0 });
    expect(fast.result().breakdown.tools).toMatchObject({ commands: 4, unmeasured: 0 });
    const attempt = createAttemptMeasurement(() => processRunner.createProcessMeasurement({ intervalMs: 20, maxReadBytes: 65536, maxProcesses: 64 }), () => performance.now());
    const [model, tool] = await Promise.all([
      runNodeProcess({ ...input, args: ['-e', parent, cpu] }, undefined, undefined, undefined, attempt.model),
      runHostShell({ cwd: input.cwd, command: `node -e '${cpu}'`, measure: attempt.observe.shell }),
    ]);
    expect([model.exitCode, tool.exitCode]).toEqual([0, 0]);
    const total = attempt.result(), parts = total.breakdown;
    expect(parts.model.tailGapMs).toBeGreaterThanOrEqual(0);
    expect(parts.tools.commands).toBe(1);
    expect(parts.tools.userCpuUsec).toBeGreaterThan(0);
    expect(total.userCpuUsec).toBe(parts.model.userCpuUsec! + parts.tools.userCpuUsec!);
    expect(total.peakMemoryBytes).toBe(Math.max(parts.model.peakMemoryBytes!, parts.tools.peakMemoryBytes!));
    expect(total.durationMs).toBe(parts.model.durationMs);
    const unavailable = processRunner.createProcessMeasurement({ intervalMs: 20, maxReadBytes: 1, maxProcesses: 64 });
    const early = processRunner.createProcessMeasurement({ intervalMs: 20, maxReadBytes: 65536, maxProcesses: 64 });
    const others = Array.from({ length: 7 }, () => processRunner.createProcessMeasurement({ intervalMs: 20, maxReadBytes: 65536, maxProcesses: 64 }));
    const cancel = new AbortController();
    const load = { ...input, args: ['-e', parent, cpu] };
    const cancelAt = setTimeout(() => cancel.abort(), 150);
    try {
      const [stopped, unmeasured, ...completed] = await Promise.all([
        runNodeProcess(load, cancel.signal, undefined, undefined, early),
        runNodeProcess(load, undefined, undefined, undefined, unavailable),
        ...others.map(other => runNodeProcess(load, undefined, undefined, undefined, other)),
      ]);
      expect(stopped.reason).toBe('cancelled');
      expect(completed.every(result => result?.exitCode === 0)).toBe(true);
      expect(unmeasured.exitCode).toBe(0);
      for (const other of others) {
        expect(other.result().userCpuUsec).toBeGreaterThan(0);
        expect(other.result().durationMs).toBeGreaterThan(early.result().durationMs!);
      }
      expect(unavailable.result()).toMatchObject({ source: null, userCpuUsec: null, systemCpuUsec: null, peakMemoryBytes: null });
    } finally { clearTimeout(cancelAt); }
    expect(await runNodeProcess({ ...input, executable: join(input.cwd, 'absent') })).toMatchObject({ started: false, reason: 'start-failed', exitCode: null, signal: null });
    expect(await runNodeProcess({ ...input, args: ['-e', 'process.kill(process.pid,"SIGTERM")'] })).toMatchObject({ started: true, reason: 'signal', exitCode: null, signal: 'SIGTERM' });
    expect(await runNodeProcess({ ...input, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 100 })).toMatchObject({ started: true, reason: 'timeout', signal: 'SIGKILL' });
    expect(await runNodeProcess(input, AbortSignal.abort())).toMatchObject({ started: false, reason: 'cancelled', exitCode: null });
  });
  it('enforces separate stdout/stderr byte limits and rejects lossy argv/environment values', async () => {
    const input = await fixture('process.stdout.write("x".repeat(10000))');
    const result = await runNodeProcess({ ...input, outputBytes: 32 });
    expect(result).toMatchObject({ reason: 'output-limit', stdoutTruncated: true });
    expect(Buffer.from(result.stdoutBase64, 'base64')).toHaveLength(32);
    const errResult = await runNodeProcess({ ...input, args: ['-e', 'process.stderr.write("x".repeat(10000))'], outputBytes: 32 });
    expect(errResult).toMatchObject({ reason: 'output-limit', stderrTruncated: true });
    expect(Buffer.from(errResult.stderrBase64, 'base64')).toHaveLength(32);
    for (const changes of [{ args: ['\ud800'] }, { args: ['a\0'] }, { env: { BAD: '\udfff' } }, { env: { 'BAD=KEY': 'x' } }]) {
      await expect(runNodeProcess({ ...input, ...changes })).rejects.toMatchObject({ code: 'PROCESS_RUNNER_INVALID' });
    }
  });
  it('kills the owned process group when aborting a confirmed live child and descendant', async () => {
    const input = await fixture('const fs=require("node:fs");const c=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"inherit"});fs.writeFileSync("pids.tmp",JSON.stringify([process.pid,c.pid]));fs.renameSync("pids.tmp","pids");setInterval(()=>{},1000)');
    const controller = new AbortController(); const pending = runNodeProcess(input, controller.signal); let pids: number[] = [];
    try {
      for (let i = 0; i < 200; i++) { try { pids = JSON.parse(await readFile(join(input.cwd, 'pids'), 'utf8')); break; } catch { await sleep(10); } }
      expect(pids).toHaveLength(2); for (const pid of pids) expect(() => process.kill(pid, 0)).not.toThrow();
      controller.abort(); expect(await pending).toMatchObject({ started: true, reason: 'cancelled', signal: 'SIGKILL' });
      for (const pid of pids) {
        // Root close does not synchronize the kernel's scheduling of every descendant.
        // Observe bounded eventual termination; a surviving process still fails this test.
        let state = 'unknown'; const deadline = Date.now() + 2000;
        do {
          try { state = (await readFile(`/proc/${pid}/stat`, 'utf8')).split(') ')[1]!.split(' ')[0]!; }
          catch (error) { if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ESRCH')) state = 'absent'; else throw error; }
          if (['absent', 'Z', 'X'].includes(state)) break;
          await sleep(10);
        } while (Date.now() < deadline);
        expect(['absent', 'Z', 'X']).toContain(state);
      }
    } finally { controller.abort(); await pending; for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } } }
  });
  it.skipIf(!process.env.DECKENT_TEST_DOCKER_IMAGE)('executes a real isolated Docker worker with the explicit profile', async () => {
    const input = await fixture(''); const workspace = join(input.cwd, 'workspace'); await mkdir(workspace);
    const supervisor = new DockerSupervisor({ executable: '/usr/bin/docker', workspaceRoot: input.cwd, imageId: process.env.DECKENT_TEST_DOCKER_IMAGE!, uid: process.getuid!(), gid: process.getgid!(), logMaxSizeKiB: 64, logMaxFiles: 2, memoryBytes: 268435456, pids: 64, cpus: 1, tmpBytes: 16777216, deadlineMs: 10000, controlTimeoutMs: 10000, outputBytes: 65536 }, createScopedNodeDockerRunner({ cwd: input.cwd, env: {} }));
    const request = { protocolVersion: 1 as const, identity: { runId: 'r', taskId: 't', attemptId: randomUUID(), scopeId: 's', layoutRevision: 'l', generation: 1 }, workspace, argv: ['node', '-e', 'console.log("scoped")'] };
    try { expect(await supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 0 }, stdout: 'scoped\n', interrupted: false }); }
    finally { await supervisor.release(request); }
  }, 20000);
});
