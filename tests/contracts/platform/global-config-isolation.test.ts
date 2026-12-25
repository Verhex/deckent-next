import { rename, rmdir, mkdtemp, mkdir, writeFile, readFile, readdir, link, symlink, unlink, rm, open, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { replaceFolder } from '../support/target-swap.js';
import { liveEnvironment, personAsked, assertGlobalConfigEnvironment, globalConfigOptions, globalStateRoot, readGlobalFolder, sameGlobalFolder, loadConfig, loadConfigLanguage, withConfigLayersLocked, clearConfigCache, resolveGlobalScopePaths, resolveGlobalConfigPaths, resolveGlobalStateRoot, PRODUCT_LAYOUT_REGISTRY } from '#platform/index.js';
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), lstat: vi.fn(actual.lstat) };
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
it('keeps fallback cache entries out of explicit inspection of a shared file and skips linked backups', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-config-\u202eshared-')); roots.push(root);
  const dir = join(root, '.deckent'), path = join(dir, 'config.json'), options = { env: { DECKENT_GLOBAL_HOME: dir } };
  await mkdir(dir);
  await writeFile(path, '[]');
  const backup = `${path}.bak.2026-12-19T12-00-00.000Z.11111111-1111-4111-8111-111111111111`;
  await writeFile(backup, '{}');
  await writeFile(join(root, 'foreign'), '{}');
  await link(join(root, 'foreign'), backup.replace('12-19', '12-20'));
  await writeFile(backup.replace('12-19', '12-21'), '{');
  await writeFile(backup.replace('12-19', '12-22'), '');
  const fallback = await loadConfig(root, options);
  await expect(loadConfig(root, { ...options, requireValidGlobal: true })).rejects.toMatchObject({
    code: 'CONFIG_READ_IO_HOLD', params: { path: path.replace('\u202e', ' '), reason: 'malformed-global', backupPath: backup.replace('\u202e', ' ') },
  });
  expect(await loadConfig(root, options)).toBe(fallback);
  expect(await readFile(path, 'utf8')).toBe('[]');
});
it('isolates global config without merging legacy fields or redirecting project data, including cache hits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-global-isolation-')); roots.push(root);
  const home = join(root, 'home'), global = join(root, 'next-global'), project = join(root, 'project');
  for (const path of [join(home, '.deckent'), global, join(project, '.deckent')]) await mkdir(path, { recursive: true });
  const legacy = '{"provider_limits":{"unknown":1},"approval":{"legacy":true}}\n';
  await writeFile(join(home, '.deckent/config.json'), legacy);
  await writeFile(join(global, 'config.json'), JSON.stringify({ language: 'tr' }));
  const data = join(root, 'project-data');
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data } }));
  const env = { HOME: home, USERPROFILE: home, DECKENT_GLOBAL_HOME: global };
  for (let i = 0; i < 2; i++) expect(await loadConfig(project, { env })).toMatchObject({ language: 'tr', productLayout: { root: data } });
  await expect(loadConfig(project, { env: { HOME: home, USERPROFILE: home } })).rejects.toMatchObject({ code: 'CONFIG_VALIDATION' });
  expect((await loadConfig(project, { env, globalOnly: true })).productLayout.root).toBe(global);
  expect((await loadConfig(project, { env: { ...env, DECKENT_HOME: join(root, 'explicit-data') } })).productLayout.root).toBe(join(root, 'explicit-data'));
  expect(await readFile(join(home, '.deckent/config.json'), 'utf8')).toBe(legacy);
  const local = join(project, '.deckent'), alias = join(root, 'alias'), file = join(local, 'config.json');
  await symlink(local, alias, 'junction');
  await writeFile(file, '{"language":"en"}');
  for (const selection of [{ HOME: project, USERPROFILE: project }, { DECKENT_HOME: local },
    { DECKENT_GLOBAL_HOME: alias, DECKENT_HOME: global }]) {
    const inputs = { env: selection, heal: false };
    expect(await loadConfigLanguage(project, inputs)).toBe('en');
    const first = await loadConfig(project, inputs);
    expect(await loadConfig(project, inputs)).toBe(first);
    await withConfigLayersLocked(project, inputs, async () => {
      expect(await readdir(join(local, 'config.json.write-lock'))).toEqual(['owner.json']);
    });
    expect(await readdir(local)).toEqual(['config.json']);
  }
  await unlink(file);
  const inputs = { env: { DECKENT_GLOBAL_HOME: alias }, heal: false };
  const empty = await loadConfig(project, inputs);
  await withConfigLayersLocked(project, inputs, async () => {});
  const separate = join(root, 'separate');
  await mkdir(separate);
  await unlink(alias); await symlink(separate, alias, 'junction');
  expect(await loadConfig(project, inputs)).not.toBe(empty);
  expect(await readdir(local)).toEqual([]);
  expect(await readdir(separate)).toEqual([]);
  await writeFile(join(separate, 'config.json'), '{"language":"en"}');
  await writeFile(file, '{"language":"en"}');
  await withConfigLayersLocked(project, inputs, async () => {
    for (const directory of [local, separate]) expect(await readdir(join(directory, 'config.json.write-lock'))).toEqual(['owner.json']);
  });
  await link(file, join(root, 'extra-link'));
  await expect(loadConfig(project, inputs)).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
  expect((await loadConfig(project, { ...inputs, globalOnly: true })).language).toBe('en');
});
it('resolves an explicit global root across platforms without HOME, while rejecting relative roots', () => {
  expect(resolveGlobalScopePaths('linux', { DECKENT_GLOBAL_HOME: '/next/global' })).toMatchObject({ configDir: '/next/global', home: null, source: 'env-override' });
  expect(resolveGlobalScopePaths('darwin', { HOME: '/Users/u', USERPROFILE: '/Users/u', DECKENT_GLOBAL_HOME: '/next/global', DECKENT_HOME: '/project/data' }).stateDir).toBe('/next/global');
  expect(resolveGlobalConfigPaths({ DECKENT_GLOBAL_HOME: 'D:\\Next\\global' }, 'win32').platformPath).toBe('D:\\Next\\global\\config.json');
  expect(() => resolveGlobalScopePaths('linux', { HOME: '/h', USERPROFILE: '/h', DECKENT_GLOBAL_HOME: 'relative' })).toThrow('LAYOUT_ROOT_INVALID');
  // P5a: the CLI bootstrap's node:-only resolver names the same root (its env key from the registry JSON) or refuses where the host unit throws.
  const key = PRODUCT_LAYOUT_REGISTRY.globalRootEnvironmentKey;
  for (const [platform, env] of [['linux', { HOME: '/h' }], ['darwin', { HOME: '/Users/u', DECKENT_HOME: '/project/data' }], ['win32', { USERPROFILE: 'C:\\u', [key]: 'D:\\g\\..\\global' }],
    ['win32', { HOMEDRIVE: 'C:', HOMEPATH: '\\u' }], ['linux', { [key]: '/g/./x/' }], ['linux', { HOME: '/h', [key]: 'relative' }], ['linux', { HOME: '/h*' }], ['linux', {}], ['linux', { HOME: 'h', [key]: '/g' }]] as const) {
    let host: string | null; try { host = resolveGlobalScopePaths(platform, env).stateDir; } catch { host = null; }
    const found = resolveGlobalStateRoot(env, platform);
    expect({ platform, env, root: found.ok ? found.root : null }).toEqual({ platform, env, root: host });
  }
});

it('leaves simulated foreign platform roots to the requested platform', async () => {
  const platform = process.platform === 'linux' ? 'darwin' : 'wsl';
  const env = { HOME: '/simulated/home' };
  expect((await globalConfigOptions({ env, platform })).env).toBe(env);
  expect(resolveGlobalConfigPaths(env, platform).platformPath).toBe('/simulated/home/.deckent/config.json');
});

it('recognises an existing global folder by identity, whatever its name, and one not created yet by its path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-global-folder-')); roots.push(root);
  const folder = async (name: string) => readGlobalFolder((await globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: join(root, name) } })).env);
  await mkdir(join(root, 'a')); await mkdir(join(root, 'b')); await symlink(join(root, 'a'), join(root, 'alias'));
  const [a, b, alias, absent, other] = await Promise.all(['a', 'b', 'alias', 'absent', 'other'].map(folder));
  expect(absent).toEqual({ path: join(root, 'absent'), file: null });
  expect([sameGlobalFolder(a!, alias!), sameGlobalFolder(a!, b!), sameGlobalFolder(absent!, absent!), sameGlobalFolder(absent!, other!), sameGlobalFolder(a!, { path: a!.path, file: null })]).toEqual([true, false, true, false, false]);
  // Created between the preview and the service's own look: still the same place.
  await mkdir(join(root, 'absent')); expect(sameGlobalFolder(absent!, await folder('absent'))).toBe(true);
  expect(await readGlobalFolder({})).toBeNull(); expect([sameGlobalFolder(null, null), sameGlobalFolder(null, a!), sameGlobalFolder(a!, null)]).toEqual([true, false, false]);
});

it('a selected folder stays that physical folder at one path; one not created yet becomes only the folder its own writer creates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-global-identity-')); roots.push(root);
  const folder = join(root, 'folder'), changed = { code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } };
  await mkdir(folder);
  for (const existing of [true, false]) {
    const name = existing ? folder : join(root, 'absent'), options = await globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: name } });
    // Every later copy of the environment is judged with the first selection.
    const copy = { ...options.env };
    await assertGlobalConfigEnvironment(copy);
    if (!existing) {
      // Another process's first use, before a person was asked anything: that folder is taken once and is the selected one from then on.
      const early = (await globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: name } })).env; await mkdir(name);
      await assertGlobalConfigEnvironment(early, { create: true }); await rename(name, `${name}.taken`); await mkdir(name);
      await expect(assertGlobalConfigEnvironment(early)).rejects.toMatchObject(changed); await rmdir(name);
      // Made by anybody else after a card was shown: the person may have answered for another folder, so nothing is written there.
      personAsked(); await mkdir(name);
      for (const use of [{}, { create: true }]) await expect(assertGlobalConfigEnvironment(copy, use)).rejects.toMatchObject(changed);
      await rmdir(name);
      // Operations of this process that all began before it existed create it once and share its identity.
      const second = await globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: name } });
      await Promise.all([options.env, copy, second.env].map(env => assertGlobalConfigEnvironment(env, { create: true }))); await assertGlobalConfigEnvironment(second.env);
    }
    await assertGlobalConfigEnvironment(copy);
    const seen = await readGlobalFolder(options.env);
    replaceFolder(name);
    for (const env of [options.env, copy]) await expect(assertGlobalConfigEnvironment(env)).rejects.toMatchObject(changed);
    await expect(globalConfigOptions(options)).rejects.toMatchObject(changed);
    expect(await readGlobalFolder(copy)).toEqual(seen);
    expect(sameGlobalFolder(seen, await readGlobalFolder((await globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: name } })).env))).toBe(false);
  }
});

it.each(['folder', 'link'])('a selection fixes only the global folder and adds or changes no name: each one stays live, in the selection and in options built from it (%s)', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-global-live-')); roots.push(root);
  const folder = join(root, 'folder'), name = kind === 'link' ? join(root, 'name') : folder; await mkdir(folder); if (kind === 'link') await symlink(folder, name);
  const env: NodeJS.ProcessEnv = { DECKENT_GLOBAL_HOME: name, WITHDRAWN: 'yes', KEY: 'old' }, first = await globalConfigOptions({ env }), selected = { ...first, ...(await globalConfigOptions(first)) };
  expect(Object.keys(selected.env).sort()).toEqual(['DECKENT_GLOBAL_HOME', 'KEY', 'WITHDRAWN']);
  delete env['WITHDRAWN']; env['KEY'] = 'new'; env['ADDED'] = 'now';
  expect([selected.env['WITHDRAWN'], 'WITHDRAWN' in selected.env, selected.env['KEY'], selected.env['ADDED']]).toEqual([undefined, false, 'new', 'now']);
  expect(Object.fromEntries(Object.entries({ ...selected.env }))).toEqual(env); expect(JSON.parse(JSON.stringify(selected.env))).toEqual(env);
  // One fixed name over a live environment (a turn's reply language): a withdrawn name stays withdrawn and the selection goes with it.
  const spoken = liveEnvironment(selected.env, { DECKENT_LANGUAGE: 'tr' }); env['KEY'] = 'newer';
  expect([spoken['DECKENT_LANGUAGE'], spoken['KEY'], 'WITHDRAWN' in spoken, env['DECKENT_LANGUAGE']]).toEqual(['tr', 'newer', false, undefined]);
  expect([globalStateRoot(selected.env), globalStateRoot({ ...selected.env })]).toEqual([folder, folder]);
  await assertGlobalConfigEnvironment(selected.env);
  // The name itself moving to another folder is a change, never followed.
  await mkdir(join(root, 'other')); env['DECKENT_GLOBAL_HOME'] = join(root, 'other');
  for (const each of [selected.env, spoken]) await expect(assertGlobalConfigEnvironment(each)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
});
it.skipIf(process.platform !== 'linux')('reads through the first use and the replacement of a global config by another process, and still refuses a link that leads nowhere and a hard link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-global-race-')); roots.push(root);
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const project = join(root, 'project'), global = join(root, 'global'), path = join(global, 'config.json'), options = { env: { DECKENT_GLOBAL_HOME: global } };
  await mkdir(join(project, '.deckent'), { recursive: true });
  const refused = { code: 'CONFIG_READ_IO_HOLD' };
  await symlink(join(root, 'nowhere'), global);
  await expect(loadConfigLanguage(project, options)).rejects.toMatchObject(refused);
  await unlink(global);
  // Another process makes the folder right after this reader found none.
  let made = false;
  vi.mocked(open).mockImplementation(async (...args) => {
    try { return await actual.open(...args); }
    catch (error) { if (args[0] === global && !made) { made = true; await mkdir(global); await writeFile(path, '{"language":"tr"}'); } throw error; }
  });
  try { expect(await loadConfigLanguage(project, options)).toBe('tr'); } finally { vi.mocked(open).mockImplementation(actual.open); }
  expect(made).toBe(true);
  // Another process replaces the file between the name lookup and the stat: the old file has no name left (0 links).
  let replaced = false;
  vi.mocked(lstat).mockImplementation((async (...args: Parameters<typeof lstat>) => {
    if (replaced || !String(args[0]).startsWith('/proc/self/fd/') || !await readFile(args[0]).then(text => String(text).includes('"tr"'), () => false)) return actual.lstat(...args);
    replaced = true;
    const old = await actual.open(args[0], 'r');
    try { await writeFile(`${path}.next`, '{"language":"en"}'); await rename(`${path}.next`, path); return await old.stat(args[1]); } finally { await old.close(); }
  }) as typeof lstat);
  try { expect(await loadConfigLanguage(project, options)).toBe('en'); } finally { vi.mocked(lstat).mockImplementation(actual.lstat); }
  expect(replaced).toBe(true);
  await link(path, join(root, 'second-name'));
  await expect(loadConfigLanguage(project, options)).rejects.toMatchObject(refused);
});
