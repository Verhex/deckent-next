import { withExclusiveFileLock } from '#adapters/core/file-lock/index.js';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { getEventListeners, once } from 'node:events';
import { resolve } from 'node:path';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { reserveWorkerLogin, headlessLoginLockPath, nativeCliHeadless, withHeadlessLoginLock } from '#adapters/core/native-cli-headless/index.js';
import { DeckentError } from '#platform/index.js';
import { auditLogin, loginOccupancy, workerLogin, workerLoginNotices, stopLogin, reopenLogin } from '#adapters/core/native-cli-registry/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID } from '#domain/index.js';
import { CODEX_FAMILY } from '../../fixtures/native-headless/codex.js';
import { FAMILY } from '../../fixtures/native-headless/stream.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-login-custody-')); roots.push(root);
  const configDir = join(root, 'login'), stateDir = join(root, 'connection'), locks = join(root, 'login-locks');
  await mkdir(configDir, { mode: 0o700 }); await mkdir(locks, { mode: 0o700 });
  const base = nativeCliHeadless(FAMILY)!;
  const entry = { ...base, headless: { ...base.headless, isolation: { ...base.headless.isolation, refreshLock: { ...base.headless.isolation.refreshLock, waitMs: 30, pollMs: 2 } } } };
  return { configDir, stateDir, entry, marker: headlessLoginLockPath(configDir, stateDir) };
}
async function checkWorkerReservations(marker: string, use: Parameters<typeof reserveWorkerLogin>[1]) {
  const entry = nativeCliHeadless(CODEX_FAMILY)!;
  const metadata = await withExclusiveFileLock(marker + '.metadata', { waitMs: 0, pollMs: 1 });
  const reserve = (signal = new AbortController().signal) => reserveWorkerLogin(entry, { ...use }, signal);
  const signals = Array.from({ length: 8 }, () => new AbortController().signal);
  const pending = Promise.all(signals.map(signal => reserve(signal)));
  try {
    // Hold the writer until every reservation is polling, or an immediate refusal is observable.
    await Promise.race([pending, vi.waitFor(() => {
      for (const signal of signals) expect(getEventListeners(signal, 'abort')).not.toHaveLength(0);
    })]);
    expect(loginOccupancy(marker).execution).toBe(0);
  } finally { metadata!.release(); }
  const reservations = await pending;
  try {
    expect(reservations.filter(Boolean)).toHaveLength(8);
    expect(loginOccupancy(marker).execution).toBe(8);
    expect(await reserve()).toBeNull();
  } finally { for (const release of reservations) await release?.(); }
  expect(loginOccupancy(marker).execution).toBe(0);
  const writerLock = await withExclusiveFileLock(marker + '.metadata', { waitMs: 0, pollMs: 1 });
  const cancellation = new AbortController();
  try {
    const cancelled = reserve(cancellation.signal);
    await vi.waitFor(() => expect(getEventListeners(cancellation.signal, 'abort')).not.toHaveLength(0));
    cancellation.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  } finally { writerLock!.release(); }
  expect(loginOccupancy(marker).execution).toBe(0);
}
it.skipIf(process.platform !== 'linux')('does not reclaim an old live holder and never runs its callback', async () => {
  const f = await fixture(); await writeFile(f.marker, JSON.stringify({ pid: process.pid, atMs: 0, token: 'legacy' }), { mode: 0o600 });
  let ran = false;
  await expect(withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 999_999, async () => { ran = true; })).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY', params: { holder: 'legacy-process' } });
  expect(ran).toBe(false); expect(JSON.parse(await readFile(f.marker, 'utf8')).token).toBe('legacy');
  const linked = f.stateDir + '-linked';
  await symlink(join(f.stateDir, '..'), linked);
  const linkedRead = await withHeadlessLoginLock(f.entry, f.configDir, join(linked, 'connection'), Date.now,
    async () => { throw new Error('unexpected sign-in'); }).catch((error: unknown) => error);
  expect(linkedRead).toBeInstanceOf(DeckentError);
  if (!(linkedRead instanceof DeckentError)) throw new Error('Missing lock diagnostic');
  expect(linkedRead.localize?.('en').message).toContain('Use the real path');
  expect(linkedRead.localize?.('tr').message).toContain('gerçek yolunu kullanın');
});
it.skipIf(process.platform !== 'linux')('holds the same kernel inode through a long approval wait, releases on cancellation, and never overlaps contenders', async () => {
  const f = await fixture(); let release!: () => void, entered!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const running = withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 0, async () => { entered(); await barrier; throw new Error('cancelled'); });
  await started; let calls = 0;
  try {
    const waiter = withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 999_999, async () => { calls++; });
    await expect(waiter).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY', params: { holder: 'guard' } });
    const fault = await waiter.catch((error: DeckentError) => error);
    if (!(fault instanceof DeckentError)) throw new Error('The second waiter did not return its diagnostic');
    expect.soft(fault.localize?.('en').message).toBe('The sign-in lock guard remained held at the end of the wait.');
    expect.soft(fault.localize?.('tr').message).toBe('Bekleme sonunda giriş kilidi koruması hâlâ tutuluyordu.');
  } finally { release(); }
  await expect(running).rejects.toThrow('cancelled'); expect(calls).toBe(0);
  await withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 999_999, async () => { calls++; }); expect(calls).toBe(1);
  const ledger = join(f.stateDir, 'fixture.db');
  await mkdir(f.stateDir); await writeFile(ledger, 'fixture');
  const use = { configDir: f.configDir, stateDir: f.stateDir, resourceKey: 'fixture', family: CODEX_FAMILY, ledger };
  expect(workerLogin(use, true)).toMatchObject({ state: 'ready', limit: 8 });
  const entry = nativeCliHeadless(CODEX_FAMILY)!;
  const other = ledger + '.copy'; await writeFile(other, 'fixture');
  const second = { ...use, ledger: other, resourceKey: 'other' };
  expect(workerLogin(second, true)?.state).toBe('ready');
  expect(workerLogin(use)?.state).toBe('ready');
  const alias = ledger + '.alias';
  await symlink(ledger, alias);
  expect(workerLogin({ ...use, ledger: alias }, true)?.state).toBe('ready');
  await (await import('node:fs/promises')).rename(ledger, ledger + '.backup');
  await writeFile(ledger, 'new inode');
  expect(workerLogin(use, true)?.state).toBe('ready');
  const linked = f.stateDir + '-linked';
  await symlink(join(f.stateDir, '..'), linked);
  expect(workerLogin({ ...use, stateDir: join(linked, 'connection') })?.limit).toBe(8);
  const external = await fixture();
  expect(workerLogin({ ...use, configDir: external.configDir }, true)?.limit).toBe(1);
  await checkWorkerReservations(f.marker, use);
  const ready: number[] = [], gate = Promise.withResolvers<void>(), all = Promise.withResolvers<void>();
  const workers = Array.from({ length: 8 }, (_, i) => withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {
    const child = spawn(process.execPath, ['-e', 'process.send("ready");process.on("message",()=>process.exit(0))'], { env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message'); ready.push(i); if (ready.length === 8) all.resolve();
      await gate.promise;
    } finally { child.kill(); await exited; }
  }, undefined, i % 2 ? second : use));
  const joined = Promise.all(workers);
  let ninth: Promise<void> | undefined;
  try {
    await Promise.race([all.promise, joined]);
    expect(ready).toHaveLength(8);
    const impatient = { ...entry, headless: { ...entry.headless, isolation: { ...entry.headless.isolation, refreshLock: f.entry.headless.isolation.refreshLock } } };
    const unexpected = async () => { throw new Error('unexpected spawn'); };
    await expect(withHeadlessLoginLock(impatient, f.configDir, f.stateDir, Date.now, unexpected, undefined, use)).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY' });
    await expect(withHeadlessLoginLock(impatient, f.configDir, f.stateDir, Date.now, unexpected)).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY' });
    ninth = withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => { ready.push(8); }, undefined, second);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(ready).toHaveLength(8);
  } finally { gate.resolve(); await joined; }
  await ninth;
  expect(ready).toHaveLength(9);
  const short = { ...entry, headless: { ...entry.headless, isolation: { ...entry.headless.isolation, refreshLock: f.entry.headless.isolation.refreshLock } } };
  const config = { provider_invocation_profiles: { profiles: [{ scopeId: 'scope', protocol: { family: CODEX_FAMILY },
    adapter: { id: NATIVE_CLI_HEADLESS_ADAPTER_ID, definition: { schemaVersion: 1, executable: process.execPath,
      configDir: f.configDir, stateDir: f.stateDir, ownerUid: process.getuid!(), minCliVersion: '1.0.0', delegatedUse: null } } }] } };
  const workerRelease = await reserveWorkerLogin(short, use, new AbortController().signal);
  expect(loginOccupancy(f.marker)).toMatchObject({ execution: 1, terminationUnconfirmed: false });
  await workerRelease!.markTerminationUnconfirmed!();
  expect(loginOccupancy(f.marker)).toMatchObject({ execution: 1, terminationUnconfirmed: true });
  expect(workerLoginNotices(config, 'scope')).toMatchObject({ loginTerminationUnconfirmed: true });
  expect(workerLoginNotices(config, 'another-scope')).not.toHaveProperty('loginTerminationUnconfirmed');
  const changed = vi.fn(), notice = vi.fn();
  const login = withHeadlessLoginLock(short, f.configDir, f.stateDir, Date.now, changed, undefined, undefined, notice);
  try {
    await vi.waitFor(() => expect(notice).toHaveBeenCalledWith(1));
    await new Promise(resolve => setTimeout(resolve, short.headless.isolation.refreshLock.waitMs * 2));
    expect(await reserveWorkerLogin(short, second, new AbortController().signal)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  } finally { await workerRelease!(); await login; }
  expect(changed).toHaveBeenCalledOnce();
  expect(loginOccupancy(f.marker)).toMatchObject({ execution: 0, terminationUnconfirmed: false });
  expect(workerLoginNotices(config, 'scope')).not.toHaveProperty('loginTerminationUnconfirmed');
  const staleIntent = f.marker + '.intent-' + randomUUID(), unsafe = f.marker + '.pending-' + randomUUID();
  const unsafeIntent = f.marker + '.intent-' + randomUUID();
  await symlink(unsafe, unsafeIntent);
  await writeFile(staleIntent, '', { mode: 0o600 }); await writeFile(unsafe, 'untouched', { mode: 0o644 });
  await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {}, undefined, use);
  await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {});
  expect(await fs.promises.readlink(unsafeIntent)).toBe(unsafe);
  await expect(readFile(staleIntent)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(unsafe, 'utf8')).toBe('untouched'); await rm(unsafe);
  const changedIntent = f.marker + '.intent-' + randomUUID();
  const heldIntent = await withExclusiveFileLock(changedIntent, { waitMs: 0, pollMs: 1 });
  try {
    await chmod(changedIntent, 0o644);
    expect(loginOccupancy(f.marker).pending).toBe(false);
    await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {}, undefined, use);
  } finally { heldIntent!.release(); }
  const original = fs.readFileSync;
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof original>) => {
    if (args[0] === '/proc/locks') throw new Error('hidden');
    return original(...args);
  }) as typeof original);
  try {
    expect(workerLogin(use)).toMatchObject({ limit: 1, unobservable: true });
    const release = await reserveWorkerLogin(short, use, new AbortController().signal);
    expect(release).toBeTypeOf('function');
    try { expect(await reserveWorkerLogin(short, second, new AbortController().signal)).toBeNull(); }
    finally { await release!(); }
  } finally { spy.mockRestore(); }
  const partial = f.marker + '.pending-' + randomUUID(), temporary = join(f.stateDir, '..', 'login-locks', '.tmp-' + randomUUID());
  await writeFile(partial, '{', { mode: 0o600 });
  const live = await withExclusiveFileLock(temporary, { waitMs: 0, pollMs: 1 });
  try {
    await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {}, undefined, use);
    expect(await readFile(temporary, 'utf8')).toBe('');
    await expect(readFile(partial)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { live!.release(); }
  let released = false;
  await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => {
    const writer = await withExclusiveFileLock(f.marker + '.metadata', { waitMs: 0, pollMs: 1 });
    setTimeout(() => { writer!.release(); released = true; }, 50);
  }, undefined, use);
  expect(released).toBe(true);
  await expect(readFile(temporary)).rejects.toMatchObject({ code: 'ENOENT' });
  const orphan = f.marker + '.use-orphan';
  await writeFile(orphan, '{', { mode: 0o600 });
  await withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => { calls++; });
  expect(calls).toBe(2);
  stopLogin(f.marker);
  expect(workerLogin(use)).toMatchObject({ state: 'stopped', limit: 0 });
  await expect(withHeadlessLoginLock(entry, f.configDir, f.stateDir, Date.now, async () => { calls++; }, undefined, use))
    .rejects.toMatchObject({ code: 'HEADLESS_LOGIN_REQUIRED' });
  expect(calls).toBe(2);
  expect(workerLogin(second)?.state).toBe('stopped');
  reopenLogin(f.marker);
  expect(workerLogin(second)?.limit).toBe(8);
  await writeFile(f.marker + '.pending-interrupted', '{', { mode: 0o600 });
  const events: unknown[] = [];
  const drain = () => auditLogin(f.marker, 'fixture', 'scope', { principal: { issuer: 'host', subject: 'person' }, document: { revision: 'policy' } },
    async work => work({ load: () => null, record: event => events.push(event) }));
  await expect(auditLogin(f.marker, 'fixture', 'scope', { principal: { issuer: 'host', subject: 'person' }, document: { revision: 'policy' } },
    async () => { throw new Error('audit unavailable'); })).rejects.toThrow('audit unavailable');
  await drain(); await drain();
  expect(events[0]).toMatchObject({ principal: { issuer: 'system', subject: 'login-observer' } });
  expect(events).toHaveLength(8);
  expect(events.filter(event => (event as { subject: { action: string } }).subject.action === 'unsafe-temporary')).toHaveLength(3);
  for (const action of ['unsafe-temporary', 'ledger-changed', 'malformed-recovered', 'stopped', 'reopened'])
    expect(events).toContainEqual(expect.objectContaining({ subject: { kind: 'login-coordination', resourceKey: 'fixture', action } }));
  await expect(readFile(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.skipIf(process.platform !== 'linux')('keeps malformed legacy custody closed rather than treating parse failure as release proof', async () => {
  const f = await fixture(); await writeFile(f.marker, '{broken', { mode: 0o600 });
  const refusal = () => withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 0, async () => { throw new Error('must not run'); });
  const invalidMarker = refusal();
  await expect(invalidMarker).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY' });
  expect(await readFile(f.marker, 'utf8')).toBe('{broken');
  const malformed = await invalidMarker.catch((error: unknown) => error);
  expect(malformed).toBeInstanceOf(DeckentError);
  const unreadable = malformed as DeckentError;
  expect.soft(unreadable.localize?.('en').message).toContain('no verifiable holder');
  expect.soft(unreadable.localize?.('tr').message).toContain('sahibi hâlâ doğrulanamamıştı');
  expect.soft(unreadable.localize?.('en').message).not.toContain('Another subscription Brain call');
  expect.soft(unreadable.localize?.('tr').message).not.toContain('başka bir abonelik Brain çağrısı');

  await writeFile(f.marker, JSON.stringify({ pid: process.pid, atMs: 0, token: 'live' }));
  const live = await refusal().catch((error: unknown) => error);
  expect(live).toBeInstanceOf(DeckentError);
  const observed = live as DeckentError;
  expect.soft(observed.localize?.('en').message).toContain('process ID in the sign-in lock marker still existed');
  expect.soft(observed.localize?.('tr').message).toContain('kimliğe sahip bir süreç hâlâ vardı');
  expect(JSON.parse(await readFile(f.marker, 'utf8')).token).toBe('live');
});

it.skipIf(process.platform !== 'linux')('releases kernel custody after the holder process crashes, preserving the same companion inode', async () => {
  const f = await fixture(), modulePath = resolve('src/adapters/core/local-runtime-socket/native/build/Release/peer_credentials.node');
  const child = spawn(process.execPath, ['-e', 'require(process.argv[1]).lockFile(process.argv[2]); require("node:fs").writeFileSync(process.argv[3], JSON.stringify({schemaVersion:2,pid:process.pid,atMs:0,token:"crashed"}), {mode:0o600}); process.send("held"); setInterval(() => {}, 1000);', modulePath, f.marker + '.guard', f.marker],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {} });
  let calls = 0;
  try {
    await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('lock holder exited before ready'); })]);
    await expect(withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 0, async () => { calls++; })).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY' });
    const guard = f.marker + '.guard', inode = fs.statSync(guard).ino;
    const ledger = join(f.stateDir, 'fixture.db'), entry = nativeCliHeadless(CODEX_FAMILY)!;
    await mkdir(f.stateDir); await writeFile(ledger, 'fixture');
    const use = { configDir: f.configDir, stateDir: f.stateDir, resourceKey: 'fixture', family: CODEX_FAMILY, ledger };
    expect(workerLogin(use, true)?.state).toBe('ready');
    const reserve = () => reserveWorkerLogin(entry, use, new AbortController().signal);
    expect(await reserve()).toBeNull();
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
    const release = await reserve();
    expect(release).toBeTypeOf('function');
    try {
      expect(fs.statSync(guard).ino).toBe(inode);
      expect(JSON.parse(await readFile(f.marker, 'utf8'))).toEqual({ schemaVersion: 3, shared: true });
    } finally { await release!(); }
    for (const invalid of ['{broken', JSON.stringify({ schemaVersion: 2, pid: child.pid, token: 'partial' }),
      JSON.stringify({ schemaVersion: 4, pid: child.pid, atMs: 0, token: 'unknown' })]) {
      await writeFile(f.marker, invalid);
      await expect(reserve()).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY', params: { holder: 'legacy-unverified' } });
      expect(await readFile(f.marker, 'utf8')).toBe(invalid);
    }
    await writeFile(f.marker, JSON.stringify({ pid: process.pid, atMs: 0, token: 'live' }));
    expect(await reserve()).toBeNull();
    expect(JSON.parse(await readFile(f.marker, 'utf8')).token).toBe('live');
    await writeFile(f.marker, JSON.stringify({ schemaVersion: 2, pid: child.pid, atMs: 0, token: 'crashed' }));
    await withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 1, async () => { calls++; });
    expect(calls).toBe(1);
    const record = f.marker + '.use-crashed';
    await writeFile(f.marker, JSON.stringify({ schemaVersion: 3, shared: true }), { mode: 0o600 });
    const owner = spawn(process.execPath, ['-e', 'require(process.argv[1]).lockFile(process.argv[2]); require("node:fs").writeFileSync(process.argv[2], JSON.stringify({schemaVersion:1,pid:process.pid,resourceKey:"one"})); process.send("held"); setInterval(() => {}, 1000);', modulePath, record],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: {} });
    try {
      await Promise.race([once(owner, 'message'), once(owner, 'exit').then(() => { throw Error('owner exited'); })]);
      await expect(withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, Date.now, async () => { calls++; })).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_BUSY' });
      expect(await readFile(record, 'utf8')).toContain('one');
    } finally { if (owner.exitCode === null && owner.signalCode === null) { const end = once(owner, 'exit'); owner.kill('SIGKILL'); await end; } }
    await withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, Date.now, async () => { calls++; });
    expect(calls).toBe(2);
    await expect(readFile(record)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; } }
});

it.skipIf(process.platform !== 'linux')('refuses a linked marker before following it or running the callback', async () => {
  const f = await fixture(), target = f.marker + '.sentinel'; await writeFile(target, 'private-fixture', { mode: 0o600 }); await symlink(target, f.marker);
  await expect(withHeadlessLoginLock(f.entry, f.configDir, f.stateDir, () => 0, async () => { throw new Error('must not run'); })).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED' });
  expect(await readFile(target, 'utf8')).toBe('private-fixture');
});
