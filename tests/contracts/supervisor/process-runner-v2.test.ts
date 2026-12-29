import { mkdir, readdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareNativeWorkerObservation, runHostShell } from '#adapters/index.js';
import { createAttemptMeasurement } from '#engine/index.js';
import { createProcessMeasurement, processCommandSchema, runNodeProcess } from '#adapters/core/process-runner/index.js';
// Redirect only the synthetic service's kernel files. Keep real descriptor pinning and reads.
const virtual = vi.hoisted(() => ({ root: '', unit: 'test-meter.service', populated: false }));
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  const service = `/user.slice/user@${process.getuid?.()}.service/${virtual.unit}`, mount = '/sys/fs/cgroup' + service;
  const local = (path: string) => virtual.root && (path === mount || path.startsWith(mount + '/')) ? virtual.root + path.slice(mount.length) : path;
  return { ...fs,
    realpath: (path: string) => virtual.root && path === mount ? path : fs.realpath(path),
    statfs: (path: string) => virtual.root && path === mount ? { type: 0x63677270 } : fs.statfs(path),
    lstat: (path: string) => fs.lstat(local(path)), opendir: (path: string) => fs.opendir(local(path)),
    open: (path: string, flags: number, mode?: number) => fs.open(virtual.root && path === '/proc/self/cgroup' ? virtual.root + '/membership' : local(path), flags, mode),
    async mkdir(path: string, options: object) {
      if (!virtual.root || !path.startsWith(mount + '/')) return fs.mkdir(path, options);
      const leaf = local(path);
      await fs.mkdir(leaf, options);
      for (const [name, data] of Object.entries({ 'cgroup.procs': '', 'cpu.stat': 'user_usec 123\nsystem_usec 45', 'memory.current': '512',
        'memory.peak': '1024', 'cgroup.events': virtual.populated ? 'populated 1' : 'populated 0' })) await fs.writeFile(leaf + '/' + name, data);
    },
    async rmdir(path: string) {
      if (!virtual.root || !path.startsWith(mount + '/')) return fs.rmdir(path);
      const leaf = local(path);
      for (const name of await fs.readdir(leaf)) await fs.unlink(leaf + '/' + name);
      await fs.rmdir(leaf);
    },
  };
});
async function checkDelegation(root: string) {
  const unit = virtual.unit;
  const directory = join(root, 'delegated');
  await mkdir(directory);
  await writeFile(join(directory, 'membership'), `0::/user.slice/user@${process.getuid?.()}.service/${unit}/subgroup\n`);
  const empty = 'deckent-attempt-' + randomUUID(), live = 'deckent-attempt-' + randomUUID();
  for (const name of [empty, live, 'deckent-attempt-foreign']) {
    await mkdir(join(directory, name));
    await writeFile(join(directory, name, 'cgroup.events'), name === live ? 'populated 1' : 'populated 0');
  }
  virtual.root = directory;
  try {
    const bounds = { intervalMs: 5000, maxReadBytes: 4096, maxProcesses: 32, userServiceUnit: unit };
    expect(await prepareNativeWorkerObservation({ scope: 'system', unit }, bounds.maxReadBytes)).toEqual({});
    await prepareNativeWorkerObservation({ scope: 'user', unit: 'other.service' }, bounds.maxReadBytes);
    expect(await readdir(directory)).toContain(empty);
    expect(await prepareNativeWorkerObservation({ scope: 'user', unit }, bounds.maxReadBytes)).toEqual({ nativeResourceServiceUnit: unit });
    const retained = [live, 'deckent-attempt-foreign', 'membership'].sort();
    expect((await readdir(directory)).sort()).toEqual(retained);
    for (const populated of [false, true]) {
      virtual.populated = populated;
      const meter = createProcessMeasurement(bounds);
      expect(await meter.prepare()).toBeTypeOf('number');
      meter.joinedCgroup();
      await meter.finish();
      expect(meter.result()).toMatchObject(populated ? { source: null, userCpuUsec: null }
        : { source: 'cgroup-v2', userCpuUsec: 123, systemCpuUsec: 45, peakMemoryBytes: 1024, peakKind: 'kernel' });
      await vi.waitFor(async () => expect((await readdir(directory)).sort()).toEqual(retained));
    }
    // A populated leaf refuses its terminal read. Only the last live group sample may survive.
    const attempt = createAttemptMeasurement(() => createProcessMeasurement({ ...bounds, intervalMs: 20 }), () => performance.now());
    const tool = await runHostShell({ cwd: root, measure: attempt.observe.shell,
      command: 'test ! -e /proc/self/fd/4 && test ! -e /proc/self/fd/5 && sleep 0.35' });
    expect(tool.exitCode).toBe(0);
    expect(attempt.result()).toMatchObject({ source: 'cgroup-v2', userCpuUsec: 123, breakdown: {
      model: { source: null }, tools: { source: 'cgroup-v2', commands: 1, peakMemoryBytes: 1024 } } });
    await vi.waitFor(async () => expect((await readdir(directory)).sort()).toEqual(retained));
  } finally { virtual.root = ''; virtual.populated = false; }
}
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function v2(code: string, extra: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-runner-v2-')); roots.push(root);
  return { schemaVersion: 2 as const, requestId: randomUUID(), executable: process.execPath, args: ['-e', code], cwd: root, env: {}, timeoutMs: 5000, outputBytes: 4096,
    maxLineBytes: 256, ...extra };
}
const text = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');
describe.skipIf(process.platform !== 'linux')('process runner v2 (S3-2): stdin, lines, graceful stop', () => {
  it('keeps v1 strict: stdin, grace and line bounds exist only in v2', () => {
    const base = { schemaVersion: 1, requestId: randomUUID(), executable: '/bin/true', args: [], cwd: '/', env: {}, timeoutMs: 1, outputBytes: 1 };
    for (const extra of [{ stdinBase64: '' }, { interruptGraceMs: 1 }, { maxLineBytes: 1 }, { stderrBytes: 1 }]) expect(processCommandSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    expect(processCommandSchema.safeParse({ ...base, schemaVersion: 2, stdinBase64: 'not base64!' }).success).toBe(false);
    expect(processCommandSchema.safeParse({ ...base, schemaVersion: 2, stdinBase64: '', interruptGraceMs: 1, maxLineBytes: 1, stderrBytes: 1 }).success).toBe(true);
  });
  it('a late launch refusal after preparation never spawns a process', async () => {
    const spawned = vi.fn(), beforeSpawn = async () => { throw new Error('held'); };
    await expect(runNodeProcess(await v2('process.exit(0)'), undefined, Object.assign(() => undefined, { beforeSpawn, spawned }))).rejects.toThrow('held');
    expect(spawned).not.toHaveBeenCalled();
  });
  it('delivers bounded stdin bytes and complete lines in order, the last unterminated line at close', async () => {
    const lines: string[] = [];
    const input = await v2('let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>process.stdout.write("a\\n"+s.toUpperCase()+"\\nlast"))',
      { stdinBase64: Buffer.from('hello stdin').toString('base64') });
    const result = await runNodeProcess(input, undefined, line => { lines.push(line); });
    expect(result).toMatchObject({ reason: 'exit', exitCode: 0 });
    expect(lines).toEqual(['a', 'HELLO STDIN', 'last']);
    expect(text(result.stdoutBase64)).toBe('a\nHELLO STDIN\nlast');
    await checkDelegation(input.cwd);
    const memberPath = join(input.cwd, 'membership'), programPath = join(input.cwd, 'pinned-program');
    await writeFile(programPath, 'program-pin\n');
    const membership = await open(memberPath, 'w+');
    try {
      for (const writable of [true, false]) {
        const pinned = await open(programPath, 'r');
        const fd = writable ? membership.fd : pinned.fd;
        let reportedPid = 0, joined = false;
        const meter = createProcessMeasurement({ intervalMs: 20, maxReadBytes: 4096, maxProcesses: 32 });
        const command = { ...input, executable: '/bin/sh', args: ['-c', 'trap "" INT; exec "$0" "$@"', '/bin/sh', '-c',
          'test ! -e /proc/self/fd/4 && test ! -e /proc/self/fd/5 && read -r pin <&3 && printf "%s\\n%s\\n" "$$" "$pin"'] };
        const observed = await runNodeProcess(command, undefined, Object.assign(() => undefined, { spawned: (pid: number) => { reportedPid = pid; } }),
          pinned.fd, { ...meter, async prepare() { return fd; }, joinedCgroup() { joined = true; } }).finally(() => pinned.close());
        expect(observed).toMatchObject({ reason: 'exit', exitCode: 0, stderrBase64: '' });
        expect(text(observed.stdoutBase64)).toBe(`${reportedPid}\nprogram-pin\n`);
        expect(joined).toBe(writable);
        if (joined) expect(await readFile(memberPath, 'utf8')).toBe(`${reportedPid}\n`);
      }
    } finally { await membership.close(); }
  });
  it('lets the line consumer stop the process group at once and ignores later lines', async () => {
    const lines: string[] = [];
    const input = await v2('process.stdout.write("one\\ntwo\\nthree\\n");setInterval(()=>{},1000)', { interruptGraceMs: 60000 });
    const started = Date.now();
    const result = await runNodeProcess(input, undefined, line => { lines.push(line); return line === 'two' ? 'stop' : undefined; });
    expect(result).toMatchObject({ started: true, reason: 'stopped', signal: 'SIGKILL' });
    expect(lines).toEqual(['one', 'two']);
    expect(Date.now() - started).toBeLessThan(30000);
  });
  it('awaits event-time notices before later output and bounds a stuck or failed delivery', async () => {
    const order: string[] = [];
    const input = await v2('process.stdout.write("paid\\nanswer\\n")');
    const result = await runNodeProcess(input, undefined, async line => {
      if (line === 'paid') { await new Promise(resolve => setTimeout(resolve, 20)); order.push('notice-delivered'); }
      else { expect(order).toEqual(['notice-delivered']); order.push(line); }
    });
    expect(result).toMatchObject({ reason: 'exit', exitCode: 0 });
    expect(order).toEqual(['notice-delivered', 'answer']);
    for (const cause of ['cancel', 'timeout']) {
      const controller = new AbortController();
      let release!: () => void, entered!: () => void, consumerSignal: AbortSignal | undefined;
      const ready = new Promise<void>(resolve => { entered = resolve; });
      const delivery = new Promise<void>(resolve => { release = resolve; });
      const pending = runNodeProcess(await v2('process.stdout.write("paid\\nanswer\\n");setInterval(()=>{},1000)', { timeoutMs: cause === 'timeout' ? 200 : 5000 }),
        controller.signal, async (_line, signal) => { consumerSignal = signal; entered(); await delivery; });
      await ready;
      if (cause === 'cancel') controller.abort();
      expect(await pending).toMatchObject({ reason: cause === 'cancel' ? 'cancelled' : 'timeout' });
      expect(consumerSignal?.aborted).toBe(true); release();
    }
    const seen: string[] = [];
    expect(await runNodeProcess(await v2('process.stdout.write("paid\\nanswer\\n");setInterval(()=>{},1000)'), undefined, async line => {
      seen.push(line); throw new Error('delivery');
    })).toMatchObject({ reason: 'stopped' });
    expect(seen).toEqual(['paid']);
    expect(await runNodeProcess(await v2('process.stdout.write("paid\\nanswer\\n")', { timeoutMs: 200 }), undefined, () => new Promise(() => undefined)))
      .toMatchObject({ reason: 'timeout' });
  });
  it('refuses a line over the line bound and a stderr flood over its own bound', async () => {
    expect(await runNodeProcess(await v2('process.stdout.write("x".repeat(1000));setInterval(()=>{},1000)'), undefined, () => undefined))
      .toMatchObject({ reason: 'line-limit', signal: 'SIGKILL' });
    const flood = await runNodeProcess(await v2('process.stderr.write("e".repeat(5000));setInterval(()=>{},1000)', { stderrBytes: 64 }));
    expect(flood).toMatchObject({ reason: 'output-limit', stderrTruncated: true });
    expect(Buffer.from(flood.stderrBase64, 'base64')).toHaveLength(64);
    await expect(runNodeProcess({ ...(await v2('')), maxLineBytes: undefined }, undefined, () => undefined)).rejects.toMatchObject({ code: 'PROCESS_RUNNER_INVALID' });
  });
  it('interrupts first on timeout and cancel: a child that ends its turn on SIGINT exits by itself', async () => {
    const code = 'process.on("SIGINT",()=>{process.stdout.write("interrupted\\n");process.exit(130)});process.stdout.write("ready\\n");setInterval(()=>{},1000)';
    const timed = await runNodeProcess(await v2(code, { timeoutMs: 300, interruptGraceMs: 10000 }), undefined, () => undefined);
    expect(timed).toMatchObject({ reason: 'timeout', exitCode: 130, signal: null });
    expect(text(timed.stdoutBase64)).toContain('interrupted');
    const controller = new AbortController(), pending = runNodeProcess(await v2(code, { interruptGraceMs: 10000 }), controller.signal,
      line => { if (line === 'ready') controller.abort(); });
    expect(await pending).toMatchObject({ reason: 'cancelled', exitCode: 130, signal: null });
  });
  it('kills the group after the grace bound when SIGINT is ignored', async () => {
    const started = Date.now();
    const result = await runNodeProcess(await v2('process.on("SIGINT",()=>{});setInterval(()=>{},1000)', { timeoutMs: 200, interruptGraceMs: 300 }));
    expect(result).toMatchObject({ reason: 'timeout', signal: 'SIGKILL' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
  });
});
