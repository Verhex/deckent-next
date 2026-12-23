import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

// A real publication with one filesystem call on the document replaced: the folder is exchanged, or the disk fails, exactly there.
const fault = vi.hoisted(() => ({ open: null as null | ((path: string) => Promise<void> | void), rename: null as null | (() => Promise<void> | void) }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    open: async (...args: Parameters<typeof actual.open>) => { await fault.open?.(String(args[0])); return actual.open(...args); },
    rename: async (...args: Parameters<typeof actual.rename>) => { if (/\/\.secrets[^/]*\.tmp$/u.test(String(args[0]))) await fault.rename?.(); return actual.rename(...args); } };
});
const { encryptedFileSecretStoreFactory, fileSecretStoreFactory } = await import('#adapters/core/secret-store/index.js');
const { installMachineTrust } = await import('#adapters/core/secret-store/internal/encrypted.js');
const { machineStoreTrust } = await import('#adapters/core/secret-store/internal/machine-trust.js');
const { assertGlobalConfigEnvironment, globalConfigOptions, resolveGlobalScopePaths, resolveProductLayout } = await import('#platform/index.js');
const { legacyEnvelope } = await import('../support/sealed-codec.js');
const { TARGET_SWAPS, targetSwap } = await import('../support/target-swap.js');

const CANARY = 'synthetic-canary-publication-not-a-real-key', roots: string[] = [];
afterEach(async () => { fault.open = fault.rename = null; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
/** The encrypted store's real signed machine record, in an account home of its own beside the two folders. */
const machine = ({ env, root }: { env: Record<string, string | undefined>; root: string | null }) => {
  const account = env['HOME']!, project = join(account, 'project'), layout = resolveProductLayout({ projectRoot: project, root: project });
  return machineStoreTrust({ root: root!, layout, identitySettings: undefined, project: { layout, identitySettings: undefined }, projectId: 'project', selection: 'b'.repeat(64), backups: [project],
    owner: { installationId: 'installation', principal: { issuer: 'host', subject: String(process.getuid!()) } }, checkTarget: () => assertGlobalConfigEnvironment(env), authorize: async () => true },
  { home: join(account, 'account'), unsafeStoreDirectory: async () => null, observe: async () => ({ machine: 'a'.repeat(64), disk: 'd'.repeat(64), device: '1', store: 'f'.repeat(64) }) });
};
installMachineTrust(machine as never);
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
