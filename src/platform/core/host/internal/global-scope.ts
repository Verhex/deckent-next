import { backgroundWouldRecreate, canonicalLocation, existingParent, makeFolderIn, makePinnedFolder, makePrivateDirectory, PinnedFileError, type FolderBase } from '#platform/core/utils/index.js';
import { lstat, stat } from 'node:fs/promises';
import { basename, dirname, posix, win32, type PlatformPath } from 'node:path';
import { resolveProductLayout, productResourcePath, LayoutError } from './layout/resolve.js';
import { PRODUCT_LAYOUT_REGISTRY } from '#platform/core/common/index.js';
import { resolveGlobalStateRoot } from '#platform/core/state-root/index.js';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { envValue, type Environment } from './env.js';
import { detectWslLinux, type KernelIdentityReader } from './wsl-detect.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type GlobalScopePlatform = 'linux' | 'wsl' | 'darwin' | 'win32';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface GlobalScopePaths {
  readonly platform: GlobalScopePlatform;
  readonly source: 'env-override' | 'platform-convention';
  readonly home: string | null;
  readonly configDir: string;
  readonly dataDir: string;
  readonly cacheDir: string | null;
  readonly stateDir: string;
}
export function normalizeGlobalScopePlatform(platform: string, env: Environment, kernel?: KernelIdentityReader): GlobalScopePlatform {
  if (platform === 'linux') return detectWslLinux(env, kernel) ? 'wsl' : 'linux';
  if (platform === 'win32' || platform === 'darwin' || platform === 'wsl') return platform;
  throw ErrorRegistry.createError('UNSUPPORTED_PLATFORM', { params: { platform } });
}
// Explicit return type: an inferred one is emitted as `import("path").PlatformPath`, a bare specifier the published declarations refuse.
export function pathApi(platform: string): PlatformPath { return platform === 'win32' ? win32 : posix; }
export function resolveGlobalScopePaths(platform: GlobalScopePlatform, env: Environment, options: { readonly ignoreProjectOverride?: boolean } = {}): GlobalScopePaths {
  platform = normalizeGlobalScopePlatform(platform, env);
  // Global installation state can be isolated without relocating every project workspace. P5a: the one resolver the CLI bootstrap uses too.
  const found = resolveGlobalStateRoot(env, platform, options);
  if (!found.ok) throw found.code === 'LAYOUT_ROOT_INVALID' || found.code === 'LAYOUT_PATH_UNEXPRESSIBLE' ? new LayoutError(found.code) : ErrorRegistry.createError('HOME_NOT_RESOLVED');
  const { home, override } = found, root = selectedRoot(env, found.root);
  // No host home means no implicit scratch location: callers must supply a platform-local location.
  const cacheDir = !home ? null : platform === 'win32'
    ? win32.join(envValue(env, 'LOCALAPPDATA') ?? win32.join(home, 'AppData', 'Local'), 'deckent')
    : platform === 'darwin' ? posix.join(home, 'Library', 'Caches', 'deckent')
      : posix.join(envValue(env, 'XDG_CACHE_HOME') ?? posix.join(home, '.cache'), 'deckent');
  return { platform, source: override ? 'env-override' : 'platform-convention', home,
    configDir: root, dataDir: root, stateDir: root, cacheDir };
}
/** The installation's global state root for this process environment; null when neither HOME nor an override names one (BWRAP-SELECT:
 * the bundled bubblewrap's verified copy lives in its `bin/`). The same resolver places the CLI's compile cache (P5a). */
export function globalStateRoot(env: Environment = process.env, platform: string = process.platform): string | null {
  const found = resolveGlobalStateRoot(env, platform);
  return found.ok ? selectedRoot(env, found.root) : null;
}
// Keep the original spelling across environment copies without exporting it as a process variable.
const selectedName = Symbol('globalConfigName');
/** The physical folder the name led to when it was selected, shared by every copy of that environment. A folder not created yet has no identity. Creating it
 * gives it one; until a person was asked something, the first folder that appears there (another process's first use) does too. */
const selectedFolder = Symbol('globalConfigFolder');
/** The same for the root of a reader that ignores the project override (instruction consent, image builders); the same object when both names are one. */
const selectedShared = Symbol('globalSharedFolder');
interface FolderSelection { readonly name: string; folder: GlobalFolder; readonly asked: number;
  /** For a folder that did not exist: the one above it that did. It is made only there. */ readonly base: FolderBase | null;
  /** This process made the folder after it was selected. */ made?: boolean }
type SelectedEnvironment = Environment & { readonly [selectedName]?: string; readonly [selectedFolder]?: FolderSelection; readonly [selectedShared]?: FolderSelection | null };
/** The selected physical folder in place of the name it was selected by. Carried here and never as a `DECKENT_GLOBAL_HOME` value, so a reader that ignores the
 * project override (`ignoreProjectOverride`), whose name differs, keeps its own root. */
const selectedRoot = (env: SelectedEnvironment, root: string): string =>
  [env[selectedFolder], env[selectedShared]].find(selection => selection?.name === root)?.folder.path ?? root;
/** P5a: the configured and conventional installation roots of each environment, including roots that do not exist yet. An environment selected by
 * `globalConfigEnvironment` keeps its configured name here: floors observe the link themselves, so they protect and report the same paths. */
export function agentGlobalStateRoots(environments: readonly SelectedEnvironment[]): string[] {
  return [...new Set(environments.flatMap(environment => {
    const resolved = environment[selectedName] ?? globalStateRoot(environment), home = environment['HOME'], conventional = home ? globalStateRoot({ HOME: home }) : null;
    return [...resolved ? [resolved] : [], ...conventional && conventional !== resolved ? [conventional] : []];
  }))];
}
/** Every question put to a person closes the selections made before it: a folder that did not exist then and was made by anybody else is refused, because
 * the person may have answered for it. One count for the process: a selection that belongs to another question is only judged more strictly. */
let asked = 0;
export function personAsked(): void { asked++; }
export async function globalConfigEnvironment(env: SelectedEnvironment, platform: string = process.platform): Promise<SelectedEnvironment> {
  // WSL uses the Linux Node binary. Never resolve a simulated foreign platform against this filesystem.
  if ((platform === 'wsl' ? 'linux' : platform) !== process.platform) return env;
  const root = globalStateRoot(env);
  if (!root || env[selectedName]) return env;
  const unavailable = () => { throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE'); };
  const select = async (name: string): Promise<FolderSelection> => {
    const folder = await observeFolder(await canonicalLocation(name).catch(unavailable));
    return { name, asked, folder, base: folder.file === null ? await existingParent(folder.path).catch(unavailable) : null };
  };
  const main = await select(root), shared = resolveGlobalStateRoot(env, platform, { ignoreProjectOverride: true });
  // An unreadable shared root concerns only its own readers: `bindGlobalFolder` refuses there.
  return pinned(env, { [selectedName]: root, [selectedFolder]: main, [selectedShared]: !shared.ok ? null : shared.root === root ? main : await select(shared.root).catch(() => null) });
}
/** One environment with some values fixed and everything else, the folder selection included, still read from the caller's when asked for. */
export const liveEnvironment = (env: Environment, fixed: Environment): Environment => pinned(env, fixed);
/** Only the folder selection is fixed; every name is read from the caller's environment at the moment it is asked for. A copy would keep a value the
 * environment lost since (a withdrawn launch variable, a changed key) and let a check just before a send pass on it. */
function pinned(env: SelectedEnvironment, fixed: SelectedEnvironment): SelectedEnvironment {
  const from = (key: PropertyKey) => Object.hasOwn(fixed, key) ? fixed : env;
  return new Proxy({}, {
    get: (_target, key) => Reflect.get(from(key), key),
    has: (_target, key) => Reflect.has(from(key), key),
    ownKeys: () => [...new Set([...Reflect.ownKeys(env), ...Reflect.ownKeys(fixed)])],
    getOwnPropertyDescriptor: (_target, key) => { const found = Reflect.getOwnPropertyDescriptor(from(key), key); return found && { ...found, configurable: true }; },
    set: (_target, key, value) => !Object.hasOwn(fixed, key) && Reflect.set(env, key, value),
    defineProperty: (_target, key, descriptor) => !Object.hasOwn(fixed, key) && Reflect.defineProperty(env, key, descriptor),
    deleteProperty: (_target, key) => !Object.hasOwn(fixed, key) && Reflect.deleteProperty(env, key),
  });
}
/** Select once at the operation boundary, including callers that resolve a principal before building the writer. */
export async function globalConfigOptions<T extends { readonly env?: Environment; readonly platform?: string }>(options: T) {
  const supplied = options.env ?? process.env;
  const env = await globalConfigEnvironment(supplied, options.platform);
  await assertGlobalConfigEnvironment(env);
  return { ...options, env };
}
const targetChanged = () => ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD', { params: { reason: 'global-target-changed' } });
/** The selected name still leads to the selected folder, and that folder is still the same device and inode: refused when it was moved away and another one
 * took its path. An environment nobody selected is not judged. `create` (a writer, before its card): a selected folder that does not exist yet is made now;
 * `new`: and one that anybody else made, or that was there before the selection, is refused. */
export async function assertGlobalConfigEnvironment(env: SelectedEnvironment, use: { readonly create?: boolean | 'new'; readonly shared?: boolean } = {}): Promise<void> {
  const selection = use.shared ? env[selectedShared] : env[selectedFolder];
  if (selection) await assertSelection(env, selection, use.shared === true, use.create);
}
async function assertSelection(env: SelectedEnvironment, selection: FolderSelection, shared: boolean, create: boolean | 'new' = false): Promise<void> {
  // The environment stays live: a name that now says another place is a change, never followed.
  const named = resolveGlobalStateRoot(env, process.platform, { ignoreProjectOverride: shared });
  if (!named.ok || named.root !== selection.name) throw targetChanged();
  if (create && selection.folder.file === null) await createFolder(selection.folder.path, selection.base!);
  const { name, folder } = selection;
  if (await canonicalLocation(name).catch(() => null) !== folder.path) throw targetChanged();
  const actual = await observeFolder(folder.path).catch(() => { throw targetChanged(); });
  if (folder.file === null && actual.file !== null && (selection.asked === asked || created.get(folder.path)?.file === actual.file)) {
    selection.folder = actual; selection.made = created.get(folder.path)?.file === actual.file;
  } else if (folder.file !== actual.file) throw targetChanged();
  if (create && (create === 'new' ? !selection.made : selection.folder.file === null)) throw targetChanged();
}
/** The one way from an environment to a global folder that is read or written: the physical folder and the check that it is still the one the operation
 * selected. A writer passes `check` to its publication; no writer resolves the folder by name again. */
export interface BoundGlobalFolder { readonly root: string; readonly env: Environment; check(): Promise<void> }
/** `create`: a folder that does not exist yet is created and identified here, before a card names it. `shared`: the root that ignores the project override.
 * An environment nobody selected is selected now, for this one use. */
export async function bindGlobalFolder(options: { readonly env?: Environment; readonly platform?: string }, use: { readonly create?: boolean; readonly shared?: boolean } = {}): Promise<BoundGlobalFolder> {
  const platform = options.platform ?? process.platform, env: SelectedEnvironment = await globalConfigEnvironment(options.env ?? process.env, platform);
  const root = resolveGlobalScopePaths(normalizeGlobalScopePlatform(platform, env), env, { ignoreProjectOverride: use.shared === true }).stateDir;
  const selection = use.shared ? env[selectedShared] : env[selectedFolder];
  // A simulated foreign platform is never resolved against this filesystem.
  if (!env[selectedName]) return Object.freeze({ root, env, check: async () => {} });
  if (!selection) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
  await assertSelection(env, selection, use.shared === true, use.create);
  return Object.freeze({ root, env, check: () => assertSelection(env, selection, use.shared === true) });
}
/** The folders this process made, by path. Two operations that both began before the folder existed (two first requests of one service) make it once and
 * share its identity; a folder anybody else made there is never in this map. */
const created = new Map<string, GlobalFolder>(), creating = new Map<string, Promise<void>>();
function createFolder(path: string, base: FolderBase): Promise<void> {
  const making = creating.get(path) ?? makeFolder(path, base).finally(() => { creating.delete(path); });
  creating.set(path, making); return making;
}
async function makeFolder(path: string, base: FolderBase): Promise<void> {
  const known = created.get(path);
  if (known && known.file === (await observeFolder(path)).file) return;
  const admit = (folder: string) => { if (backgroundWouldRecreate(folder)) throw ErrorRegistry.createError('MANAGED_FILE_MISSING'); };
  // Another process was first: the caller decides whether its folder may still be taken.
  if (process.platform === 'linux') {
    const file = await makePinnedFolder(path, base, admit).catch(async (error: unknown) => {
      const now = (await observeFolder(base.path)).file;
      if (now === null) admit(base.path); // the project of a background pass moved away with it
      throw error instanceof PinnedFileError || now !== base.file ? targetChanged() : error; });
    if (file) created.set(path, { path, file });
    return;
  }
  await makePrivateDirectory(dirname(path)); admit(path);
  if (await makeFolderIn(dirname(path), basename(path)).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'EEXIST') return false; throw error; })) created.set(path, await observeFolder(path));
}
/** `globalConfigOptions` for an operation that will write there: the folder exists and has its identity before anything is shown. */
export async function globalWriterOptions<T extends { readonly env?: Environment; readonly platform?: string }>(options: T) {
  const selected = await globalConfigOptions(options);
  await assertGlobalConfigEnvironment(selected.env, { create: true });
  return selected;
}
/** The configured name of the global folder when it is a link, selected already or not: a selection would be whatever the link leads to. */
export const globalFolderNamedByLink = async (env: SelectedEnvironment = process.env): Promise<string | null> => {
  const name = env[selectedName] ?? globalStateRoot(env);
  return name && await lstat(name).then(info => info.isSymbolicLink(), () => false) ? name : null;
};
/** What a plan's digest binds: the physical folder, or the place of one that does not exist yet. Null: this environment has no global folder. */
export const globalFolderIdentity = async (env?: Environment, platform?: string): Promise<string | null> => { const folder = await readGlobalFolder(env, platform); return folder && (folder.file ?? folder.path); };
/** The global folder a process writes to: its path and, once it exists, its device and inode. */
export interface GlobalFolder { readonly path: string; readonly file: string | null }
async function observeFolder(path: string): Promise<GlobalFolder> {
  try { const info = await stat(path, { bigint: true }); return { path, file: `${info.dev}:${info.ino}` }; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, file: null };
    throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
  }
}
/** For an environment already selected by `globalConfigOptions`: the folder it was selected with, never the one that lies at the path by now. Null when it
 * names no global folder. */
export async function readGlobalFolder(env: SelectedEnvironment = process.env, platform: string = process.platform): Promise<GlobalFolder | null> {
  const path = globalStateRoot(env, platform);
  return path ? env[selectedFolder]?.folder ?? await observeFolder(path) : null;
}
/** An existing folder is recognised by its file identity (a second name is the same folder); one not created yet by its path. */
export const sameGlobalFolder = (expected: GlobalFolder | null, actual: GlobalFolder | null): boolean =>
  !expected || !actual ? expected === actual : expected.file ? expected.file === actual.file : expected.path === actual.path;
export function resolveGlobalConfigPaths(env: Environment = process.env, platform: string = process.platform) {
  const scope = resolveGlobalScopePaths(normalizeGlobalScopePlatform(platform, env), env);
  const api = pathApi(platform);
  const layout = resolveProductLayout({ projectRoot: scope.stateDir, root: scope.stateDir,
    bootstrapConfigPath: api.join(scope.stateDir, PRODUCT_LAYOUT_REGISTRY.resources.config), platform: platform === 'win32' ? 'win32' : 'posix' });
  return { platformPath: productResourcePath(layout, 'config') };
}

export async function resolveGlobalConfigReadPath(env: Environment = process.env, platform: string = process.platform): Promise<string> {
  return resolveGlobalConfigPaths(env, platform).platformPath;
}
