import { legacyEnvelope } from '../support/sealed-codec.js';
import { sealedDocument } from '#adapters/core/secret-store/index.js';
import { createCipheriv, randomBytes } from 'node:crypto';
import { rename, chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createEncryptedFileSecretStore, createFileSecretStore, openConfiguredSecretStore } from '#adapters/index.js';

const calls = vi.hoisted(() => ({ decrypt: 0 }));
vi.mock('node:crypto', async original => {
  const crypto = await original<typeof import('node:crypto')>();
  return { ...crypto, createDecipheriv: new Proxy(crypto.createDecipheriv, {
    apply(target, receiver, args) {
      calls.decrypt++;
      return Reflect.apply(target, receiver, args);
    },
  }) };
});
// Synthetic canary only: never a real credential.
const CANARY = 'synthetic-canary-5d21e9-not-a-real-key';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function root() {
  const base = await mkdtemp(join(tmpdir(), 'deckent-secret-sealed-'));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const global = join(base, 'global');
  await mkdir(global, { mode: 0o700 });
  return { base, global, path: join(global, 'secrets.sealed.json'), key: join(global, 'secrets.key') };
}
const store = (global: string) => legacyEnvelope(global, 'linux');
const leaks = (error: unknown) => JSON.stringify({ message: (error as Error)?.message, params: (error as { params?: unknown })?.params,
  cause: String((error as { cause?: unknown })?.cause ?? '') }).includes(CANARY);
const windows = process.platform === 'win32';

it.skipIf(windows)('requires POSIX private file secret store — encrypted backend: round trip; no value, name-value pair or plaintext document on disk', async () => {
  const f = await root(), s = store(f.global);
  expect(s.descriptor).toEqual({ id: 'core.secret-store.encrypted-file@1', writable: true, enumerable: true, encryptedAtRest: true });
  expect(await s.get('PROVIDER_TOKEN')).toBeUndefined();
  // Nothing is created by a read: no key, no store.
  expect(await readdir(f.global)).toEqual([]);
  await s.set('PROVIDER_TOKEN', CANARY);
  await s.set('ANOTHER_TOKEN', 'second-synthetic');
  expect(await s.get('PROVIDER_TOKEN')).toBe(CANARY);
  expect(await s.listNames()).toEqual(['ANOTHER_TOKEN', 'PROVIDER_TOKEN']);
  expect((await readdir(f.global)).sort()).toEqual(['secrets.key', 'secrets.sealed.json']);
  const sealed = await readFile(f.path), key = await stat(f.key);
  expect(sealed.includes(CANARY)).toBe(false);
  expect(sealed.includes('PROVIDER_TOKEN')).toBe(false);
  expect(sealed.includes('second-synthetic')).toBe(false);
  expect(Object.keys(JSON.parse(sealed.toString('utf8'))).sort()).toEqual(['algorithm', 'ciphertext', 'iv', 'schemaVersion', 'tag']);
  expect((await stat(f.path)).mode & 0o777).toBe(0o600);
  expect(key.mode & 0o777).toBe(0o600);
  expect(key.size).toBe(32);
  // A new IV per write: the same document sealed twice differs.
  const before = sealed.toString('utf8');
  await s.set('ANOTHER_TOKEN', 'second-synthetic');
  expect((await readFile(f.path, 'utf8')) === before).toBe(false);
  expect(await s.delete('PROVIDER_TOKEN')).toBe(true);
  expect(await s.delete('PROVIDER_TOKEN')).toBe(false);
  expect(await s.get('PROVIDER_TOKEN')).toBeUndefined();
  expect(await s.inspect()).toEqual({ status: 'ready', code: null });
  if (process.platform === 'linux' && process.getuid?.()) await exerciseMachineRecord();
});

it.skipIf(windows)('requires POSIX private file secret store — encrypted backend: a changed byte, a wrong key or a missing key is corrupt; nothing is re-keyed', async () => {
  const f = await root(), s = store(f.global);
  await s.set('PROVIDER_TOKEN', CANARY);
  const original = await readFile(f.path, 'utf8'), envelope = JSON.parse(original) as Record<string, string>;
  // Tampered ciphertext fails the GCM tag.
  const flipped = Buffer.from(envelope['ciphertext']!, 'base64'); flipped[0] = flipped[0]! ^ 0x01;
  await writeFile(f.path, JSON.stringify({ ...envelope, ciphertext: flipped.toString('base64') }), { mode: 0o600 });
  const tampered = await s.get('PROVIDER_TOKEN').catch((error: unknown) => error);
  expect(tampered).toMatchObject({ code: 'SECRET_STORE_CORRUPT' });
  expect(leaks(tampered)).toBe(false);
  await writeFile(f.path, original, { mode: 0o600 });
  // Another installation's key (same shape, other bytes).
  const key = await readFile(f.key); await rm(f.key);
  await writeFile(f.key, Buffer.alloc(32, 7), { mode: 0o600 });
  await expect(s.get('PROVIDER_TOKEN')).rejects.toMatchObject({ code: 'SECRET_STORE_CORRUPT' });
  // A missing key beside an existing store refuses reads and writes; the store is not replaced and no key is minted.
  await rm(f.key);
  await expect(s.get('PROVIDER_TOKEN')).rejects.toMatchObject({ code: 'SECRET_STORE_CORRUPT' });
  await expect(s.set('OTHER', 'synthetic-other')).rejects.toMatchObject({ code: 'SECRET_STORE_CORRUPT' });
  expect(await readFile(f.path, 'utf8')).toBe(original);
  expect((await readdir(f.global)).sort()).toEqual(['secrets.sealed.json']);
  expect(await s.inspect()).toEqual({ status: 'corrupt', code: 'SECRET_STORE_CORRUPT' });
  // The right key restores access.
  await writeFile(f.key, key, { mode: 0o600 });
  expect(await s.get('PROVIDER_TOKEN')).toBe(CANARY);
  // p4 e5 (R10): the same document sealed with the right key opens only under this backend's AAD; without it or under another's it is corrupt.
  for (const aad of ['deckent:core.secret-store.encrypted-file@1:envelope-v1', null, 'deckent:core.secret-store.file@1:envelope-v1']) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ schemaVersion: 1, secrets: { PROVIDER_TOKEN: CANARY } }), 'utf8'), cipher.final()]);
    await writeFile(f.path, JSON.stringify({ schemaVersion: 1, algorithm: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64') }), { mode: 0o600 });
    const replayed = await s.get('PROVIDER_TOKEN').catch((error: unknown) => error);
    if (aad?.includes('encrypted-file')) { expect(replayed).toBe(CANARY); continue; }
    expect(replayed).toMatchObject({ code: 'SECRET_STORE_CORRUPT' }); expect(leaks(replayed)).toBe(false);
  }
  // A plaintext document is not accepted as an envelope.
  await writeFile(f.path, JSON.stringify({ schemaVersion: 1, secrets: { PROVIDER_TOKEN: CANARY } }), { mode: 0o600 });
  const plain = await s.get('PROVIDER_TOKEN').catch((error: unknown) => error);
  expect(plain).toMatchObject({ code: 'SECRET_STORE_CORRUPT' });
  expect(leaks(plain)).toBe(false);
});

it.skipIf(windows).each([
  ['group-readable key', async (f: Awaited<ReturnType<typeof root>>) => { await chmod(f.key, 0o640); }],
  ['hard-linked key', async (f: Awaited<ReturnType<typeof root>>) => { await link(f.key, join(f.base, 'second-link')); }],
  ['symlinked key', async (f: Awaited<ReturnType<typeof root>>) => {
    const target = join(f.base, 'elsewhere.key'); await writeFile(target, await readFile(f.key), { mode: 0o600 });
    await rm(f.key); await symlink(target, f.key); }],
  ['short key', async (f: Awaited<ReturnType<typeof root>>) => { await rm(f.key); await writeFile(f.key, Buffer.alloc(16, 1), { mode: 0o600 }); }],
  ['group-readable store', async (f: Awaited<ReturnType<typeof root>>) => { await chmod(f.path, 0o640); }],
])('requires POSIX private file secret store — encrypted backend: an unsafe key or store is refused unread (%s)', async (_label, breach) => {
  const f = await root(), s = store(f.global);
  await s.set('PROVIDER_TOKEN', CANARY);
  await breach(f);
  const error = await s.get('PROVIDER_TOKEN').catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: 'SECRET_STORE_UNSAFE' });
  expect(leaks(error)).toBe(false);
});

it.skipIf(windows)('requires POSIX private file secret store — encrypted backend: separate from the plaintext backend and selected only explicitly', async () => {
  const f = await root(), env = { HOME: f.base, DECKENT_GLOBAL_HOME: f.global };
  await createFileSecretStore({ root: f.global, platform: 'linux' }).set('PLAIN_ONLY', 'synthetic-plain');
  // The sealed store does not read the plaintext file, and an absent `secrets` section stays the environment backend.
  expect(await store(f.global).get('PLAIN_ONLY')).toBeUndefined();
  expect(openConfiguredSecretStore({}, env, 'linux').descriptor.id).toBe('core.secret-store.env@1');
  const selected = openConfiguredSecretStore({ secrets: { store: 'core.secret-store.encrypted-file@1' } }, env, 'linux');
  expect(selected.descriptor.id).toBe('core.secret-store.encrypted-file@1');
  await expect(selected.set('SEALED_TOKEN', CANARY)).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
  await store(f.global).set('SEALED_TOKEN', CANARY);
  await expect(selected.get('SEALED_TOKEN')).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
  expect((await readFile(join(f.global, 'secrets.sealed.json'))).includes(CANARY)).toBe(false);
  // Reopen an existing envelope with no independent proof. Count only, never record arguments.
  const reopened = selected;
  for (const [label, operation] of [
    ['get', () => reopened.get('SEALED_TOKEN')],
    ['listNames', () => reopened.listNames()],
    ['inspect', () => reopened.inspect()],
    ['set', () => reopened.set('SECOND', CANARY)],
    ['delete', () => reopened.delete('SECOND')],
  ] as const) {
    calls.decrypt = 0;
    await operation().catch(() => undefined);
    expect.soft(calls.decrypt, label).toBe(0);
  }
});

it('encrypted backend: unavailable on native Windows and without an installation root', async () => {
  await expect(createEncryptedFileSecretStore({ root: 'C:\\deckent', platform: 'win32' }).set('A', 'synthetic')).rejects.toMatchObject({ code: 'SECRET_STORE_UNAVAILABLE' });
  await expect(createEncryptedFileSecretStore({ root: null, platform: 'linux' }).get('A')).rejects.toMatchObject({ code: 'SECRET_STORE_UNAVAILABLE' });
});

it('doctor names who can read the keys for each Core backend, in both languages, and the text survives the record redactor', async () => {
  const { renderDoctorReport } = await import('#surfaces/core/doctor/index.js');
  const { redactForRecord } = await import('#platform/index.js');
  const render = (backend: string, locale: 'tr' | 'en') => renderDoctorReport({ platform: 'linux', host: { cpuCores: 1, totalMemMB: 1, recommendedMaxWorkers: 1 },
    company: { companyId: 'c' }, principal: { id: 'p' }, secretStore: { backend, status: 'ready', code: null }, imageRefresh: null,
    installationBinding: null, shellRealm: null }, [], locale);
  const sealed = render('core.secret-store.encrypted-file@1', 'tr');
  expect(sealed).toContain('diğer programlar okuyabilir');
  expect(render('core.secret-store.encrypted-file@1', 'en')).toContain('other programs running as your user can');
  expect(render('core.secret-store.file@1', 'tr')).toContain('düz metin');
  expect(render('core.secret-store.env@1', 'en')).toContain('deckent secret store');
  expect(render('enterprise.secret-store.vault@1', 'en').split('\n').filter(line => line.startsWith('  '))).toEqual([]);
  for (const backend of ['core.secret-store.env@1', 'core.secret-store.file@1', 'core.secret-store.encrypted-file@1']) {
    for (const locale of ['tr', 'en'] as const) expect(redactForRecord(render(backend, locale))).toBe(render(backend, locale));
  }
});

it('the agent read floor denies both sealed-store files wherever they sit (workers and tools never read them)', async () => {
  const { createGlobMatcher, DEFAULT_WORKSPACE_READ_DENY } = await import('#adapters/index.js');
  const denied = (path: string) => DEFAULT_WORKSPACE_READ_DENY.some(pattern => createGlobMatcher(pattern)(path));
  for (const path of ['.deckent-trust/a/personal-store-trust.v1.json', 'home/.deckent-trust/a/record.tmp', 'secrets.sealed.json', 'secrets.key', 'home/.local/state/deckent/secrets.sealed.json', 'home/.local/state/deckent/secrets.key']) {
    expect(denied(path), path).toBe(true);
  }
});

/** The product's one way to make a new store folder. */
async function newFolder(folder: string) {
  const { assertGlobalConfigEnvironment, globalConfigOptions } = await import('#platform/index.js');
  const { env } = await globalConfigOptions({ env: { HOME: dirname(folder), DECKENT_GLOBAL_HOME: folder } });
  return { root: folder, createTarget: () => assertGlobalConfigEnvironment(env, { create: 'new' }) };
}
async function machineFixture() {
  const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js');
  const { resolveProductLayout } = await import('#platform/index.js');
  const f = await root(), home = join(f.base, 'account'), backup = join(f.base, 'backup'), project = join(f.base, 'project');
  await Promise.all([home, backup, project].map(path => mkdir(path, { mode: 0o700 })));
  const layout = resolveProductLayout({ projectRoot: project, root: project });
  const owner = { installationId: 'installation', principal: { issuer: 'host', subject: String(process.getuid!()) } };
  let allowed = false, device = '1', machine = 'a'.repeat(64), disk = 'd'.repeat(64);
  const host = { home, async unsafeStoreDirectory() { return null; }, async observe() { return { machine, disk, device, store: 'f'.repeat(64) }; } };
  const input = { root: f.global, layout, projectId: 'project', owner, selection: 'b'.repeat(64), backups: [project, backup], async authorize() { return allowed; } };
  const trust = machineStoreTrust(input, host), options = { root: f.global, platform: 'linux' };
  const guarded = sealedDocument(options, trust);
  return { f, trust, guarded, host, input, options, allow(value: boolean) { allowed = value; },
    observe(changes: Partial<{ device: string; machine: string; disk: string }>) { ({ device = device, machine = machine, disk = disk } = changes); } };
}

it.skipIf(process.platform !== 'linux' || !process.getuid?.())('refuses an unrelated key and invalid authenticated documents without consuming adoption', async () => {
  const { f, trust, guarded, host, allow } = await machineFixture();
  await store(f.global).set('KEY', CANARY);
  const key = await readFile(f.key), original = await readFile(f.path);
  allow(true);
  await writeFile(f.key, randomBytes(32));
  await expect(trust.adopt()).rejects.toBeDefined();
  await writeFile(f.key, key);
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('deckent:core.secret-store.encrypted-file@1:envelope-v1'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ schemaVersion: 2, secrets: { KEY: CANARY } })), cipher.final()]);
  await writeFile(f.path, JSON.stringify({ schemaVersion: 1, algorithm: 'aes-256-gcm', iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') }));
  await expect(trust.adopt()).rejects.toBeDefined();
  expect(await readdir(join(host.home, '.deckent-trust'))).toEqual([]);
  await writeFile(f.path, original);
  await trust.adopt();
  expect(await guarded.get('KEY')).toBe(CANARY);
});

it.skipIf(process.platform !== 'linux' || !process.getuid?.()).each(['previous', 'successor'])('preserves a replacement matching the %s bytes and refuses settlement', async match => {
  const { f, trust, allow, options } = await machineFixture();
  await store(f.global).set('KEY', CANARY);
  allow(true);
  await trust.adopt();
  const replacement = join(f.base, 'restore');
  await writeFile(replacement, await readFile(f.path), { mode: 0o600 });
  const expected = await stat(replacement);
  const raced = sealedDocument(options, { ...trust, publish: (root, previous, encode, write) =>
    trust.publish(root, previous, encode, async (...args) => {
      if (match === 'successor') await writeFile(replacement, args[0]);
      await rename(replacement, f.path);
      await write(...args);
    }) });
  await expect(raced.set('KEY', 'next')).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect((await stat(f.path)).ino).toBe(expected.ino);
  await expect(trust.reconcile()).rejects.toBeDefined();
  // The exchange is refused before the record names a new document: the signed bytes still open, unsigned ones never do.
  if (match === 'previous') expect(await raced.listNames()).toEqual(['KEY']);
  else await expect(raced.listNames()).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
});

it.skipIf(process.platform !== 'linux' || !process.getuid?.())('a directory swap after staging cannot redirect the first publication into a different empty directory', async () => {
  const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js');
  const { f, allow, input, host } = await machineFixture();
  const root = join(f.base, 'fresh'), parked = join(f.base, 'parked'), replacement = join(f.base, 'replacement');
  const trust = machineStoreTrust({ ...input, ...await newFolder(root) }, host);
  allow(true);
  await trust.reserve();
  const raced = sealedDocument({ root, platform: 'linux' }, { ...trust, publish: (directory, previous, encode, write) =>
    trust.publish(directory, previous, encode, async (text, beforeRename) => {
      try {
        await write(text, async temp => {
          await beforeRename!(temp);
          await rename(root, parked);
          await mkdir(root, { mode: 0o700 });
          await rename(join(parked, basename(temp)), temp);
        });
      } finally {
        await rename(root, replacement);
        await rename(parked, root);
      }
    }) });
  await expect(raced.set('KEY', CANARY)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(await readdir(replacement)).toEqual([]);
  await expect(trust.reconcile()).rejects.toBeDefined();
});

async function exerciseMachineRecord() {
  const { f, trust, guarded, input, options, host, allow, observe } = await machineFixture();
  const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js');
  const { home } = host, { owner } = input;
  const deny = async (operation: () => Promise<unknown>) => {
    calls.decrypt = 0;
    await expect(operation()).rejects.toBeDefined();
    expect(calls.decrypt).toBe(0);
  };
  await store(f.global).set('KEY', CANARY);
  const original = await readFile(f.path);
  await deny(() => guarded.listNames());
  await deny(() => trust.adopt());
  expect(await readdir(home)).toEqual([]);
  allow(true);
  for (const backups of [[], [home], [join(f.base, 'missing')]]) await deny(() => machineStoreTrust({ ...input, backups }, host).adopt());
  await trust.adopt();
  await deny(() => trust.adopt());
  allow(false);
  expect(await guarded.get('KEY')).toBe(CANARY);
  observe({ device: '2' });
  expect(await guarded.get('KEY')).toBe(CANARY);
  observe({ machine: 'c'.repeat(64) });
  await deny(() => guarded.get('KEY'));
  observe({ machine: 'a'.repeat(64), disk: 'e'.repeat(64) });
  await deny(() => guarded.listNames());
  observe({ disk: 'd'.repeat(64) });
  for (const changed of [{ owner: { ...owner, installationId: 'other' } }, { owner: { ...owner, principal: { ...owner.principal, issuer: 'elsewhere' } } },
    { selection: 'd'.repeat(64) }, { backups: [home] }]) {
    await deny(() => sealedDocument(options, machineStoreTrust({ ...input, ...changed }, host)).listNames());
  }
  await guarded.set('KEY', 'replacement');
  const current = await readFile(f.path);
  await writeFile(f.path, original);
  await deny(() => guarded.get('KEY'));
  await deny(() => guarded.set('KEY', 'blocked'));
  await deny(() => guarded.delete('KEY'));
  await rm(f.path);
  await deny(() => guarded.listNames());
  await writeFile(f.path, current, { mode: 0o600 });
  expect(await guarded.get('KEY')).toBe('replacement');
  const base = join(home, '.deckent-trust'), [name] = await readdir(base);
  const folder = join(base, name!), record = join(folder, 'personal-store-trust.v1.json');
  const saved = await readFile(record, 'utf8');
  expect(saved).not.toContain(CANARY);
  expect(saved).not.toContain('"installation": "installation"');
  expect((await stat(record)).mode & 0o777).toBe(0o600);
  expect((await stat(folder)).mode & 0o777).toBe(0o700);
  for (const changed of [saved.replace('"schemaVersion": 1', '"schemaVersion": 2'), saved.replace('"generation": 2', '"generation": 1'), '{', 'x'.repeat(16385)]) {
    await writeFile(record, changed);
    await deny(() => guarded.listNames());
  }
  await writeFile(record, saved);
  await chmod(record, 0o640);
  await deny(() => guarded.listNames());
  await chmod(record, 0o600);
  const linked = join(f.base, 'duplicate');
  await link(record, linked);
  await deny(() => guarded.listNames());
  await rm(linked);
  const interrupted = sealedDocument(options, { check: trust.check, bind: trust.bind, confirms: trust.confirms, weak: trust.weak,
    publish: (directory, previous, encode, write) => trust.publish(directory, previous, encode, async (...args) => {
      await write(...args);
      throw new Error('Interrupted after envelope publication');
    }) });
  await expect(interrupted.set('KEY', 'updated')).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const next = await readFile(f.path);
  await writeFile(f.path, original); // older than the content the write replaced; that one itself is store-trust-write.test.ts
  await deny(() => trust.reconcile());
  await deny(() => guarded.get('KEY'));
  await writeFile(f.path, next);
  expect(await guarded.get('KEY')).toBe('updated'); // automatic settlement before decryption
  await deny(() => trust.reconcile());
  await rm(join(folder, 'personal-store-trust.v1.key'));
  await deny(() => guarded.listNames());
  await rm(record);
  allow(true);
  await deny(() => trust.adopt());
  await deny(() => guarded.listNames());

  const fresh = join(f.base, 'new'), birth = machineStoreTrust({ ...input, ...await newFolder(fresh) }, host);
  const newStore = sealedDocument({ ...options, root: fresh }, birth);
  const starts = await Promise.allSettled([birth.reserve(), birth.reserve()]);
  expect(starts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(await newStore.listNames()).toEqual([]);
  allow(false);
  await deny(() => newStore.set('KEY', CANARY));
  expect(await readdir(fresh)).toEqual([]);
  allow(true);
  await newStore.set('KEY', CANARY);
  expect(await newStore.get('KEY')).toBe(CANARY);
  await Promise.all([newStore.set('TWO', '2'), newStore.set('THREE', '3')]);
  expect(await newStore.listNames()).toEqual(['KEY', 'THREE', 'TWO']);
  for (const file of ['secrets.key', 'secrets.sealed.json']) await rm(join(fresh, file));
  await deny(() => newStore.listNames());
  await deny(() => birth.reserve());
  // An installer asks nobody, so it never allows a disk that is not recognized: the first key asks the person.
  const unknown = join(f.base, 'unknown'), unasked = machineStoreTrust({ ...input, ...await newFolder(unknown) }, { ...host, async observe() { return { ...await host.observe(), store: null, weakStore: true }; } });
  await expect(unasked.reserve()).rejects.toMatchObject({ reason: 'weak-disk' }); expect(await readdir(unknown)).toEqual([]); await expect(unasked.preview(false)).resolves.toMatchObject({ empty: true, weak: true });
  const partial = join(f.base, 'partial'), interruptedBirth = machineStoreTrust({ ...input, ...await newFolder(partial) }, host);
  await interruptedBirth.reserve();
  await deny(() => interruptedBirth.publish(partial, null, async () => { throw new Error('Interrupted before key creation'); }, async () => undefined));
  await writeFile(join(partial, 'secrets.key'), 'left', { mode: 0o600 });
  await deny(() => interruptedBirth.check(partial, null));
  await rm(join(partial, 'secrets.key'));
  await expect(interruptedBirth.check(partial, null)).resolves.toBeNull(); // exactly as before the write: still an empty store
  await deny(() => interruptedBirth.reconcile());
}
