import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

// A real publication with one filesystem call replaced: the folder is exchanged, or the disk fails, exactly there.
const fault = vi.hoisted(() => ({ open: null as null | ((path: string) => Promise<void> | void), rename: null as null | (() => Promise<void> | void), request: null as null | (() => void), native: undefined as string | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    open: async (...args: Parameters<typeof actual.open>) => { await fault.open?.(String(args[0])); return actual.open(...args); },
    rename: async (...args: Parameters<typeof actual.rename>) => { if (String(args[0]).endsWith('.tmp')) await fault.rename?.(); return actual.rename(...args); } };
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
const { globalConfigOptions } = await import('#platform/index.js');
const { TARGET_SWAPS, targetSwap } = await import('../support/target-swap.js');

const CANARY = 'synthetic-canary-publication-not-a-real-key', roots: string[] = [];
afterEach(async () => { fault.open = fault.rename = fault.request = null; fault.native = undefined; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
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
    if (seeded) await factory.create({ env: {}, platform: 'linux', root: folder }).set('PROVIDER_TOKEN', basename(folder));
  }
  const target = targetSwap(kind, global, a, b), { env } = await globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: global } });
  const { stateDir } = (await import('#platform/index.js')).resolveGlobalScopePaths('linux', env);
  return { target, before: { a: await contents(target.now.a), b: await contents(target.now.b) }, store: factory.create({ env, platform: 'linux', root: stateDir }) };
}
const changes = { set: (store: Awaited<ReturnType<typeof stores>>['store']) => store.set('PROVIDER_TOKEN', CANARY), delete: (store: Awaited<ReturnType<typeof stores>>['store']) => store.delete('PROVIDER_TOKEN') };
const linux = it.skipIf(process.platform !== 'linux');

linux.each(cases)('[requires Linux held directories] store: a folder exchanged while the document is being written is refused and neither store changes (%s, %s)', async (factory, kind) => {
  for (const change of Object.values(changes)) {
    const f = await stores(factory, kind); let moved = f.target.now;
    fault.open = path => { if (path.endsWith('.tmp') && basename(path).startsWith('.secrets')) { fault.open = null; moved = f.target.swap(); } };
    expect(await failure(change(f.store))).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect({ a: await contents(moved.a), b: await contents(moved.b) }).toEqual(f.before);
  }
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
  expect(await failure(changes.set(f.store))).toMatchObject({ code: 'SECRET_STORE_UNAVAILABLE' });
  fault.open = null; expect(await contents(f.target.now.a)).toEqual(f.before.a);
  // The replacement is done; opening the folder to flush it fails.
  fault.rename = () => { fault.open = path => { if (!basename(path).includes('secrets') && !dirname(path).endsWith('.write-lock')) { fault.open = null; fail(); } }; };
  const unknown = await failure(changes.set(f.store)); fault.open = null;
  expect(unknown).toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); expect(JSON.stringify(unknown)).not.toContain(CANARY);
  expect(await f.store.get('PROVIDER_TOKEN')).toBe(CANARY);
});
it.skipIf(process.platform === 'win32').each(cases)('store: a store opened on one folder never reads another that took its path (%s, %s)', async (factory, kind) => {
  const f = await stores(factory, kind); expect(await f.store.get('PROVIDER_TOKEN')).toBe('a'); f.target.swap();
  for (const read of [() => f.store.get('PROVIDER_TOKEN'), () => f.store.listNames()])
    expect(await failure(read())).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  f.target.back(); expect(await f.store.get('PROVIDER_TOKEN')).toBe('a');
});
// Fixture only: it proves which mechanism that branch uses, not that Deckent works on a Mac.
linux.each(cases)('[macOS branch as a fixture] a secret is published by the process that holds the folder; one exchanged right before it changes neither store (%s, %s)', async (factory, kind) => {
  fault.native = 'darwin';
  for (const change of Object.values(changes)) {
    const f = await stores(factory, kind); let moved = f.target.now, requests = 0;
    fault.request = () => { requests++; fault.request = null; moved = f.target.swap(); };
    expect((await failure(change(f.store)))?.code).toMatch(/^(CONFIG_CONCURRENT_REVISION_HOLD|EFFECT_OUTCOME_UNKNOWN)$/u);
    expect(requests).toBe(1); expect(await contents(moved.b)).toEqual(f.before.b);
    const g = await stores(factory, kind); await change(g.store); expect(await contents(g.target.now.a)).not.toEqual(g.before.a);
  }
  const first = await stores(factory, kind, false); await changes.set(first.store); expect(await first.store.get('PROVIDER_TOKEN')).toBe(CANARY);
}, 60_000);
