import { renameSync, symlinkSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, open, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

// A real publication with one filesystem call on the document replaced: the folder is exchanged, or the disk fails, exactly there.
const fault = vi.hoisted(() => ({ open: null as null | ((path: string) => Promise<void> | void), opened: null as null | ((handle: { close(): Promise<void> }) => void), rename: null as null | (() => Promise<void> | void), move: null as null | ((from: string, to: string) => void), listed: null as null | ((path: string) => void), mkdir: null as null | ((path: string) => void), request: null as null | (() => void), native: undefined as string | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => { const names = await actual.readdir(...args); fault.listed?.(String(args[0])); return names; }) as unknown as typeof actual.readdir,
    mkdir: (async (...args: Parameters<typeof actual.mkdir>) => { fault.mkdir?.(String(args[0])); return actual.mkdir(...args); }) as typeof actual.mkdir,
    open: async (...args: Parameters<typeof actual.open>) => { await fault.open?.(String(args[0])); const handle = await actual.open(...args); fault.opened?.(handle); return handle; },
    rename: async (...args: Parameters<typeof actual.rename>) => { if (/\/\.secrets[^/]*\.tmp$/u.test(String(args[0]))) await fault.rename?.(); fault.move?.(String(args[0]), String(args[1])); return actual.rename(...args); } };
});
// The disk under a sign-in has its own tests; here the folder, the files and the signed record are real.
vi.mock('#adapters/core/secret-store/internal/personal-host.js', async original => {
  const real = await original<typeof import('#adapters/core/secret-store/internal/personal-host.js')>();
  return { ...real, observePersonalStoreHost: async (root: string, uid: number) => ({ locationDigest: 'd'.repeat(64), mountEvidenceDigest: 'e'.repeat(64), pairPresent: true,
    keyIdentityDigest: (await real.personalPrivateFile(join(root, 'secrets.key'), uid, Number.MAX_SAFE_INTEGER))!.identity }) };
});
// The macOS branch as a fixture: the real process that holds the folder as its working directory, on this machine's own filesystem.
vi.mock('#platform/core/config/internal/target.js', async load => {
  const target = await load<typeof import('#platform/core/config/internal/target.js')>();
  return Object.defineProperty({ ...target }, 'nativePlatform', { enumerable: true, get: () => fault.native ?? target.nativePlatform });
});
vi.mock('node:child_process', async load => {
  const actual = await load<typeof import('node:child_process')>();
  return { ...actual, fork: (...args: Parameters<typeof actual.fork>) => {
    const child = actual.fork(...args), send = child.send.bind(child) as (...rest: unknown[]) => boolean;
    child.send = ((message: object, ...rest: unknown[]) => { if ('publish' in message || 'create' in message) fault.request?.(); return send(message, ...rest); }) as typeof child.send;
    return child;
  } };
});
const { encryptedFileSecretStoreFactory, fileSecretStoreFactory } = await import('#adapters/core/secret-store/index.js');
const { installMachineTrust } = await import('#adapters/core/secret-store/internal/encrypted.js');
const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js');
const { custodyDigest, observePersonalStoreHost } = await import('#adapters/core/secret-store/internal/personal-host.js');
const { localInstallationBindingSource } = await import('#adapters/core/installation-files/index.js');
const { installationBindingCaptureV2Projection } = await import('#domain/index.js');
const { PROJECT_VAULT, projectVaultKey } = await import('#engine/index.js');
const { withBoundTextTarget, serializeJsonDocument, assertGlobalConfigEnvironment, globalConfigOptions, resolveGlobalScopePaths, resolveProductLayout } = await import('#platform/index.js');
const { legacyEnvelope } = await import('../support/sealed-codec.js');
const { TARGET_SWAPS, targetSwap } = await import('../support/target-swap.js');

const CANARY = 'synthetic-canary-publication-not-a-real-key', roots: string[] = [];
afterEach(async () => { fault.open = fault.opened = fault.rename = fault.move = fault.listed = fault.mkdir = fault.request = null; fault.native = undefined; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
/** The encrypted store's real signed machine record, in an account home of its own beside the two folders. */
const machine = ({ env, root }: { env: Record<string, string | undefined>; root: string | null }) => {
  const account = env['HOME']!, project = join(account, 'project'), layout = resolveProductLayout({ projectRoot: project, root: project });
  return machineStoreTrust({ root: root!, layout, identitySettings: undefined, project: { layout, identitySettings: undefined }, projectId: 'project', selection: 'b'.repeat(64), backups: [project],
    owner: { installationId: 'installation', principal: { issuer: 'host', subject: String(process.getuid!()) } }, checkTarget: () => assertGlobalConfigEnvironment(env), authorize: async () => true },
  { home: join(account, 'account'), unsafeStoreDirectory: async () => null, observe: async () => ({ machine: 'a'.repeat(64), disk: 'd'.repeat(64), device: '1', store: 'f'.repeat(64) }) });
};
installMachineTrust(machine as never);
/** The binding a sign-in of this project would write into the store at `folder`. */
const bindingText = async (root: string, folder: string) => {
  const project = join(root, 'project'), capture = await localInstallationBindingSource(resolveProductLayout({ projectRoot: project, root: project })).capture();
  if ('status' in capture) throw new Error('no machine identity');
  return serializeJsonDocument({ schemaVersion: 1, bindingId: randomUUID(), generation: 1, uid: process.getuid!(), installationId: 'installation', principal: { issuer: 'host', subject: String(process.getuid!()) },
    locationDigest: 'd'.repeat(64), installationLocationDigest: custodyDigest(installationBindingCaptureV2Projection(capture)), keyIdentityDigest: (await observePersonalStoreHost(folder, process.getuid!())).keyIdentityDigest,
    cleanup: { state: 'complete', revision: 1 } });
};
const signed = async (root: string) => {
  const base = join(root, 'account', '.deckent-trust'), names = await readdir(base).catch(() => [] as string[]);
  return Promise.all(names.map(async name => (await readFile(join(base, name, 'personal-store-trust.v1.json'))).toString('base64')));
};
const factories = [fileSecretStoreFactory, encryptedFileSecretStoreFactory] as const;
const cases = factories.flatMap(factory => TARGET_SWAPS.map(kind => [factory, kind] as const));
const failure = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error as { code: string; params?: Record<string, unknown> });
const contents = async (folder: string) => Object.fromEntries(await Promise.all((await readdir(folder)).filter(name => !name.includes('.write-lock')).sort()
  .map(async name => [name, (await readFile(join(folder, name))).toString('base64')])));
/** Two real folders with their own stores; the store under test was opened on the first one. */
async function stores(factory: typeof factories[number], kind: typeof TARGET_SWAPS[number], seeded = true) {
  const root = await mkdtemp(join(tmpdir(), 'dk-secret-publish-')); roots.push(root);
  const global = join(root, 'global'), [a, b] = [join(root, 'a'), join(root, 'b')];
  for (const folder of [a, b]) {
    await mkdir(folder, { mode: 0o700 });
    if (seeded) await (factory === encryptedFileSecretStoreFactory ? legacyEnvelope(folder, 'linux') : factory.create({ env: {}, platform: 'linux', root: folder })).set('PROVIDER_TOKEN', basename(folder));
  }
  const target = targetSwap(kind, global, a, b), { env } = await globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: global } });
  const { stateDir } = resolveGlobalScopePaths('linux', env);
  if (factory === encryptedFileSecretStoreFactory) {
    for (const folder of ['account', 'project']) await mkdir(join(root, folder), { mode: 0o700 });
    await machine({ env, root: stateDir }).adopt();
  }
  return { root, env, stateDir, target, record: await signed(root), before: { a: await contents(target.now.a), b: await contents(target.now.b) }, store: factory.create({ env, platform: 'linux', root: stateDir }) };
}
const changes = { set: (store: Awaited<ReturnType<typeof stores>>['store']) => store.set('PROVIDER_TOKEN', CANARY), delete: (store: Awaited<ReturnType<typeof stores>>['store']) => store.delete('PROVIDER_TOKEN') };
const linux = it.skipIf(process.platform !== 'linux');

linux.each(cases)('[requires Linux held directories] store: a folder exchanged while the document is being written is refused and neither store changes (%s, %s)', async (factory, kind) => {
  for (const change of Object.values(changes)) {
    const f = await stores(factory, kind); let moved = f.target.now;
    fault.open = path => { if (path.endsWith('.tmp') && basename(path).startsWith('.secrets')) { fault.open = null; moved = f.target.swap(); } };
    expect(await failure(change(f.store))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect({ a: await contents(moved.a), b: await contents(moved.b) }).toEqual(f.before);
    expect(await signed(f.root)).toEqual(f.record); // the refusal comes before the signed record names a new document
    f.target.back(); expect(await f.store.get('PROVIDER_TOKEN')).toBe('a');
  }
});
linux.each(TARGET_SWAPS)('[requires Linux held directories] a decision about the encrypted store signs nothing after its folder was exchanged (%s)', async kind => {
  const f = await stores(encryptedFileSecretStoreFactory, kind), trust = machine({ env: f.env, root: f.stateDir }); f.target.swap();
  for (const decide of [() => trust.adopt(), () => trust.adopt(async () => {}, true), () => trust.reconcile(), () => trust.setAside(async () => {}, false), () => trust.retain({ eventId: 'waiting' } as never)])
    expect(await failure(decide())).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  expect(await signed(f.root)).toEqual(f.record);
});
// `at`: the move right before which the folder is exchanged: each of the three files, the old record's folder, the new one's name.
linux.each(TARGET_SWAPS.flatMap(kind => (['sealed.json', 'key', 'binding', 'old record', 'new record'] as const).map(at => [kind, at] as const)))('[requires Linux held directories] start-empty moves files only in the folder it was decided for (%s, %s)', async (kind, at) => {
  const f = await stores(encryptedFileSecretStoreFactory, kind); let moved = f.target.now;
  for (const folder of [f.target.now.a, f.target.now.b]) await writeFile(join(folder, 'personal-store-binding.v1.json'), basename(folder), { mode: 0o600 });
  const other = await contents(f.target.now.b), own = Object.values(await contents(f.target.now.a)).sort();
  const name = { 'sealed.json': /secrets\.sealed\.json$/u, key: /secrets\.key$/u, binding: /binding\.v1\.json$/u, 'old record': /[0-9a-f]{64}$/u, 'new record': /[0-9a-f]{64}\.[0-9a-f-]{36}$/u }[at];
  let swapped = false; fault.move = from => { if (!swapped && name.test(from)) { swapped = true; moved = f.target.swap(); } };
  expect(await failure(machine({ env: f.env, root: f.stateDir }).setAside(async () => {}, false))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(swapped).toBe(true); expect(await contents(moved.b)).toEqual(other); expect(Object.values(await contents(moved.a)).sort()).toEqual(own);
  // The same decision goes on once the person's folder is back.
  fault.move = null; f.target.back(); await machine({ env: f.env, root: f.stateDir }).setAside(async () => {}, false); expect(Object.keys(await contents(f.target.now.a)).filter(file => !file.includes('.set-aside.'))).toEqual([]);
});
linux.each(['old record', 'new record'] as const)('[requires Linux held directories] start-empty changes no record of a trust folder that took the place of the account one (%s)', async at => {
  const f = await stores(encryptedFileSecretStoreFactory, 'folder'), base = join(f.root, 'account/.deckent-trust'), other = join(f.root, 'other-trust'); await cp(base, other, { recursive: true });
  const list = async (folder: string) => (await readdir(folder, { recursive: true })).sort(), before = await list(other); let swapped = false;
  fault.move = (_, to) => { if (!swapped && (at === 'old record' ? /[0-9a-f]{64}\.set-aside\.[^/]*$/u : /\/[0-9a-f]{64}$/u).test(to)) { swapped = true; renameSync(base, base + '-moved'); renameSync(other, base); } };
  expect(await failure(machine({ env: f.env, root: f.stateDir }).setAside(async () => {}, false))).not.toBeNull();
  expect(swapped).toBe(true); expect(await list(base)).toEqual(before);
});
// `opened`: right before the account's trust folder is opened for the decision. `prepared`: after its waiting decisions were read, before the new record.
linux.each((['start-empty', 'adopt'] as const).flatMap(decision => (['opened', 'prepared'] as const).map(at => [decision, at] as const)))('[requires Linux held directories] %s writes nothing into a trust folder that took the place of the judged one (%s)', async (decision, at) => {
  const f = await stores(encryptedFileSecretStoreFactory, 'folder'), base = join(f.root, 'account/.deckent-trust'), other = join(f.root, 'other-trust');
  if (decision === 'start-empty') await cp(base, other, { recursive: true });
  // No record yet: the first decision is about to make one.
  else { await rm(base, { recursive: true }); for (const folder of [base, other]) await mkdir(folder, { mode: 0o700 }); }
  const list = async (folder: string) => (await readdir(folder, { recursive: true })).sort(), before = await list(other); let swapped = false, looks = 0;
  const swap = () => { if (swapped) return; swapped = true; renameSync(base, base + '-moved'); renameSync(other, base); };
  if (at === 'opened') fault.open = path => { if (path === base) swap(); };
  // start-empty reads the waiting decisions for the person's card and once more before it writes.
  else fault.listed = path => { if ((path === base || /^\/proc\/self\/fd\/\d+$/u.test(path)) && ++looks === (decision === 'adopt' ? 1 : 3)) swap(); };
  const trust = machine({ env: f.env, root: f.stateDir });
  expect(await failure(decision === 'adopt' ? trust.adopt() : trust.setAside(async () => {}, false))).not.toBeNull(); fault.open = fault.listed = null;
  expect(swapped).toBe(true); expect(await list(base)).toEqual(before); expect(await contents(f.target.now.a)).toEqual(f.before.a);
});
linux('[requires Linux held directories] a document lock is never made in a folder that took the path before it was opened', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dk-secret-publish-')); roots.push(root);
  const [name, a, b] = [join(root, 'global'), join(root, 'a'), join(root, 'b')]; for (const folder of [a, b]) await mkdir(folder, { mode: 0o700 });
  const target = targetSwap('folder', name, a, b); let opens = 0; const locks: string[] = [];
  // Exchanged for exactly the opening of the folder, and back before the path is asked again.
  fault.open = path => { if (path === name) { opens++; if (opens === 2) target.swap(); if (opens === 4) target.back(); } };
  fault.mkdir = path => { if (path.endsWith('.write-lock')) locks.push(path); };
  expect(await failure(withBoundTextTarget(join(name, 'document'), async () => {}, 1000))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(opens).toBeGreaterThan(1); expect(locks).toEqual([]);
});
linux.each(TARGET_SWAPS)('[requires Linux held directories] a sign-in link is written only into the folder it was made for (%s)', async kind => {
  const f = await stores(encryptedFileSecretStoreFactory, kind), trust = machine({ env: f.env, root: f.stateDir }); let moved = f.target.now;
  fault.open = path => { if (/personal-store-binding[^/]*\.tmp$/u.test(path)) { fault.open = null; moved = f.target.swap(); } };
  expect(await failure(trust.bind(await bindingText(f.root, f.stateDir)))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(fault.open).toBeNull(); expect(await contents(moved.b)).toEqual(f.before.b); expect(await contents(moved.a)).toEqual(f.before.a);
});
linux.each(cases)('[requires Linux held directories] store: a folder exchanged at the rename leaves the other store untouched and says the outcome is unknown (%s, %s)', async (factory, kind) => {
  for (const change of Object.values(changes)) {
    const f = await stores(factory, kind); let moved = f.target.now;
    fault.rename = () => { fault.rename = null; moved = f.target.swap(); };
    expect(await failure(change(f.store))).toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    expect(await contents(moved.b)).toEqual(f.before.b); expect(await contents(moved.a)).not.toEqual(f.before.a);
  }
});
linux.each(TARGET_SWAPS)('[requires Linux held directories] the first sealed write never leaves its key in a folder that took the path (%s)', async kind => {
  const f = await stores(encryptedFileSecretStoreFactory, kind, false); let moved = f.target.now;
  fault.open = path => { if (basename(path) === 'secrets.key') { fault.open = null; moved = f.target.swap(); } };
  expect(await failure(changes.set(f.store))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(await contents(moved.b)).toEqual({}); expect(await contents(moved.a)).not.toHaveProperty('secrets.sealed.json');
});
it.skipIf(process.platform === 'win32').each(factories)('$id: a disk failure before the replacement wrote nothing; one after it is an unknown outcome', async factory => {
  const f = await stores(factory, 'folder'), fail = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
  fault.open = path => { if (path.endsWith('.tmp')) fail(); };
  expect(await failure(changes.set(f.store))).toMatchObject({ code: factory === encryptedFileSecretStoreFactory ? 'SECRET_STORE_TRUST_REQUIRED' : 'SECRET_STORE_UNAVAILABLE' });
  fault.open = null; expect(await contents(f.target.now.a)).toEqual(f.before.a);
  // The replacement is done; opening the folder to flush it fails.
  fault.rename = () => { fault.open = path => { if (!basename(path).includes('secrets') && !dirname(path).endsWith('.write-lock')) { fault.open = null; fail(); } }; };
  const unknown = await failure(changes.set(f.store)); fault.open = null;
  expect(unknown).toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); expect(JSON.stringify(unknown)).not.toContain(CANARY);
  expect(await f.store.get('PROVIDER_TOKEN')).toBe(CANARY);
});
it.skipIf(process.platform === 'win32').each(cases)('store: a store opened on one folder never reads or writes another that took its path (%s, %s)', async (factory, kind) => {
  const f = await stores(factory, kind); expect(await f.store.get('PROVIDER_TOKEN')).toBe('a'); f.target.swap();
  for (const read of [() => f.store.get('PROVIDER_TOKEN'), () => f.store.listNames(), () => changes.set(f.store), () => changes.delete(f.store)])
    expect(await failure(read())).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  f.target.back(); expect(await f.store.get('PROVIDER_TOKEN')).toBe('a'); expect(await signed(f.root)).toEqual(f.record);
  expect({ a: await contents(f.target.now.a), b: await contents(f.target.now.b) }).toEqual(f.before);
});
// `at`: when another folder takes the place of the parent: after the selection, or right before the missing parent or the global folder itself is made.
linux.each((['folder', 'link'] as const).flatMap(kind => (['selected', 'missing', 'global'] as const).map(at => [kind, at] as const)))('[requires Linux held directories] a global folder is never made below another folder that took the place of its parent (%s, %s)', async (kind, at) => {
  const root = await mkdtemp(join(tmpdir(), 'dk-global-made-')), parent = join(root, 'parent'), other = join(root, 'other'), away = join(root, 'away'); roots.push(root);
  await mkdir(parent); await mkdir(other);
  const { env } = await globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: join(parent, 'missing', 'global') } });
  const swap = () => { fault.mkdir = null; renameSync(parent, away); if (kind === 'folder') renameSync(other, parent); else symlinkSync(other, parent); };
  if (at === 'selected') swap(); else fault.mkdir = path => { if (basename(path) === at) swap(); };
  expect(await failure(assertGlobalConfigEnvironment(env, { create: true }))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  expect(fault.mkdir).toBeNull(); expect(await readdir(parent)).toEqual([]);
});
linux('[requires Linux held directories] a parent this user may enter and write but not read still gets the global folder; only that flush is left out', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dk-global-made-')), parent = join(root, 'parent'), global = join(parent, 'global'); roots.push(root);
  const select = () => globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: global } });
  await mkdir(parent); await chmod(parent, 0o330);
  try { await assertGlobalConfigEnvironment((await select()).env, { create: 'new' }); } finally { await chmod(parent, 0o700); }
  expect((await stat(global)).mode & 0o777).toBe(0o700); await rm(global, { recursive: true });
  // Any other failure to flush is a failure, and a folder that cannot be closed leaves no handle behind.
  for (const call of ['sync', 'close'] as const) {
    const { env } = await select(); let opened = 0;
    // The first folder opened is the parent; the second the one it is flushed through.
    fault.opened = handle => {
      if (++opened !== (call === 'close' ? 1 : 2)) return;
      const real = handle.close.bind(handle);
      Object.defineProperty(handle, call, { configurable: true, value: async () => { if (call === 'close') await real(); throw Object.assign(new Error('disk'), { code: 'EIO' }); } });
    };
    expect(await failure(assertGlobalConfigEnvironment(env, { create: true }))).toMatchObject({ code: 'EIO' }); fault.opened = null;
    const held = await Promise.all((await readdir('/proc/self/fd')).map(fd => readlink(`/proc/self/fd/${fd}`).catch(() => ''))); expect(held.filter(path => path.startsWith(root))).toEqual([]);
    await rm(global, { recursive: true });
  }
});
linux('[requires Linux held directories] a global folder that was made is on disk: every folder that got a new entry is flushed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dk-global-made-')); roots.push(root);
  const { env } = await globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: join(root, 'missing', 'global') } }), flushed: number[] = [];
  const probe = await open(root), handles = Object.getPrototypeOf(probe) as typeof probe, real = handles.sync; await probe.close();
  const spy = vi.spyOn(handles, 'sync').mockImplementation(async function (this: typeof probe) { flushed.push((await this.stat()).ino); return real.call(this); });
  try { await assertGlobalConfigEnvironment(env, { create: 'new' }); } finally { spy.mockRestore(); }
  expect(flushed).toEqual([(await stat(root)).ino, (await stat(join(root, 'missing'))).ino]);
});
// Fixture only: it proves which mechanism that branch uses, not that Deckent works on a Mac. The installation's encrypted store needs a Linux signed record;
// a project vault does not, so it stands for the encrypted document and its key file here.
const vaultFactory = { id: 'project vault', create: ({ env, root }: { env: Record<string, string | undefined>; platform: string; root: string }) => {
  const anchor = { installationId: '11111111-1111-4111-8111-111111111111', projectId: '22222222-2222-4222-8222-222222222222' }, key = projectVaultKey(anchor as never);
  return encryptedFileSecretStoreFactory.create({ env, platform: 'linux', root: join(root, PROJECT_VAULT.directory, key), vault: { key, ...anchor } });
} };
const tree = async (folder: string) => Object.fromEntries(await Promise.all((await readdir(folder, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile() && !entry.parentPath.includes('.write-lock'))
  .map(async entry => [join(entry.parentPath, entry.name).slice(folder.length), (await readFile(join(entry.parentPath, entry.name))).toString('base64')])));
linux.each([fileSecretStoreFactory, vaultFactory].flatMap(factory => TARGET_SWAPS.map(kind => [factory, kind] as const)))('[macOS branch as a fixture] a secret is published by the process that holds the folder; one exchanged right before it changes neither store (%s, %s)', async (factory, kind) => {
  fault.native = 'darwin';
  for (const seeded of [false, true]) for (const change of Object.values(changes)) {
    if (!seeded && change === changes.delete) continue;
    const prepared = async () => {
      const f = await stores(fileSecretStoreFactory, kind, false), store = factory.create({ env: f.env, platform: 'linux', root: f.stateDir });
      if (seeded) {
        await store.set('PROVIDER_TOKEN', 'a');
        // The other folder holds a key of its own, stored under its own name.
        const own = await globalConfigOptions({ env: { HOME: f.root, DECKENT_GLOBAL_HOME: f.target.now.b } });
        await factory.create({ env: own.env, platform: 'linux', root: resolveGlobalScopePaths('linux', own.env).stateDir }).set('PROVIDER_TOKEN', 'b');
      }
      return { ...f, store, a: await tree(f.target.now.a), b: await tree(f.target.now.b) };
    };
    const f = await prepared(); let moved = f.target.now, requests = 0;
    fault.request = () => { requests++; fault.request = null; moved = f.target.swap(); };
    expect((await failure(change(f.store)))?.code).toMatch(/^(CONFIG_CONCURRENT_REVISION_HOLD|EFFECT_OUTCOME_UNKNOWN)$/u);
    expect(requests).toBe(1); expect(await tree(moved.b)).toEqual(f.b);
    const g = await prepared(); await change(g.store); expect(await tree(g.target.now.a)).not.toEqual(g.a);
    expect(await g.store.get('PROVIDER_TOKEN')).toBe(change === changes.set ? CANARY : undefined);
  }
}, 60_000);
