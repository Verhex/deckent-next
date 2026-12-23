import { mkdtemp, mkdir, symlink, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { globalConfigOptions, readGlobalFolder, sameGlobalFolder, loadConfig, clearConfigCache, resolveGlobalScopePaths, resolveGlobalConfigPaths, resolveGlobalStateRoot, PRODUCT_LAYOUT_REGISTRY } from '#platform/index.js';
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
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
