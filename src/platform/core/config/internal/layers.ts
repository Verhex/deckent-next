import { beginTimingRead } from '#platform/core/state-root/index.js';
import { assertNoUninstallHold } from './uninstall-hold.js';
import { bindConfigKnownSecrets } from './redaction-context.js';
import { configTargets, inspectConfigTarget, readConfigTarget, type ConfigTarget } from './target.js';
import { resolve, dirname } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { resolveLocale, t, type Locale } from '#platform/core/i18n/index.js';
import { ENVIRONMENT_KEYS, envValue, type Environment } from '#platform/core/host/index.js';
import { resolveGlobalConfigReadPath } from '#platform/core/host/index.js';
import { resolveProductLayout, productResourcePath, type ProductLayout, LayoutError } from '#platform/core/host/index.js';
import { getSystemProfile } from '#platform/core/host/index.js';
import { digestText, isRecord, type JsonRead, type JsonRecord } from '#platform/core/utils/index.js';
import { mergeConfigLayers } from './defaults.js';
import { CONFIG_ENVIRONMENT_KEYS } from '#platform/core/config-fields/index.js';
import { CORE_SCHEMA, configSections, configRegistryGeneration, type DeckentConfig } from './schema.js';
import { versionedConfig } from './validate/version.js';
import { applyConfigEnvironment } from './validate/environment.js';
import { resolveConfigSecrets, type SecretResolver } from './validate/interpolate.js';
import { configuredSecretResolver } from './secret-resolver.js';
import { ConfigValidationError, type ConfigWarning } from './validate/issues.js';
import { MODEL_ROLE_REPAIR, validateConfigSource } from './validate/sections.js';
import { assertConfigSecretPolicies, assertProjectLayerSecretReferences } from './validate/secret-policy.js';
import { readProjectTarget } from './heal.js';
import { latestConfigBackup } from './publication.js';
import { terminalSafeText } from '#platform/core/output/index.js';
import { inspectInstallationBootstrap, assertInstallationBootstrap, type RestoreHoldAdmission } from './bootstrap.js';
import type { BootstrapPendingAdmission } from '#platform/core/bootstrap-state/index.js';

export interface ResolvedConfig extends DeckentConfig {
  readonly projectRoot: string;
  readonly productLayout: ProductLayout;
  /** RFC 6901 pointers, relative to the canonical nested config only. */
  readonly secretPaths: readonly string[];

}
// Only the installation identity preflight of a global write. Never pass this view to a writer or policy evaluation.
export const GLOBAL_WRITE_IDENTITY = Symbol('global-write-identity');
export interface ConfigLoadOptions {
  readonly force?: boolean;
  readonly signal?: AbortSignal;
  readonly secretResolver?: SecretResolver;
  readonly env?: Environment;
  readonly platform?: string;
  readonly heal?: boolean;
  readonly globalOnly?: boolean;
  /** Explicit inspection must not mistake defaults for the contents of a broken installation file. */
  readonly requireValidGlobal?: boolean;
  readonly locale?: Locale;
  readonly onWarning?: (warning: ConfigWarning) => void;
  /** Observe-only readers (owned init identity check) under a pending transaction that publishes no project config; requires `heal: false`.
   * Changes nothing for UNSAFE/INVALID/CHANGED/UNAVAILABLE/UNSUPPORTED journals or a pending transaction that publishes config. */
  readonly pendingBootstrap?: BootstrapPendingAdmission;
  /** Astra 2471 R1: only the backup restore that completes an interrupted restore passes `admit`; every other reader refuses the hold. */
  readonly restoreHold?: RestoreHoldAdmission;
  /** Trusted uninstall recovery only, with healing disabled. Every other configured admission honors the durable fence. */
  readonly uninstallHold?: 'admit';
}
/** Resolved configs and effective validators are read-only; freeze once, including children of already-frozen layout objects. */
function freezeResolved(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  for (const child of Object.values(value)) freezeResolved(child, seen);
  Object.freeze(value);
}
interface Cached { value: ResolvedConfig; warnings: ConfigWarning[] }
const cache = new Map<string, Cached>();
export function clearConfigCache(): void { cache.clear(); }
export async function loadGlobalConfig(options: Pick<ConfigLoadOptions, 'env' | 'platform' | 'onWarning'> = {}): Promise<JsonRecord | null> {
  return readGlobalConfig(await inspectConfigTarget(await resolveGlobalConfigReadPath(options.env, options.platform)), options);
}
async function readGlobalConfig(target: ConfigTarget, options: ConfigLoadOptions, initial?: JsonRead): Promise<JsonRecord | null> {
  const path = target.path, result = initial ?? await readConfigTarget(target);
  if (result.kind === 'io') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: result.error });
  if (result.kind === 'absent') return null;
  if (result.kind === 'corrupt' || !isRecord(result.value)) {
    if (options.requireValidGlobal) {
      const backup = await latestConfigBackup(target).catch(() => undefined);
      const display = (file: string) => terminalSafeText(file).replaceAll('\n', '\\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
      throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { locale: options.locale ?? resolveLocale(undefined, options.env),
        params: { reason: 'malformed-global', path: display(path), ...(backup ? { backupPath: display(backup) } : {}) } });
    }
    options.onWarning?.({ code: 'CONFIG_GLOBAL_CORRUPT', path, message: t('config.globalCorrupt', {}, resolveLocale(undefined, options.env)) });
    return null;
  }
  try { return versionedConfig(result.value, options.onWarning, resolveLocale(undefined, options.env)); }
  catch (error) {
    if (error instanceof ConfigValidationError) throw new ConfigValidationError(error.issues, resolveLocale(undefined, options.env), Object.fromEntries(error.issues.map(issue => [issue.path, path])));
    throw error;
  }
}
/** Presentation-only projection through the same layer readers. No provider registration, secrets, healing or locks.
 * Absent language stays absent so the caller can use the system locale; this is not execution config validation. */
async function presentationLayers(projectRoot: string, options: Pick<ConfigLoadOptions, 'env' | 'platform' | 'onWarning'>, path: string) {
  const targets = await configTargets(projectRoot, options);
  const global = await readGlobalConfig(targets.global, options);
  const project = targets.shared || !targets.project ? {} : await readProjectTarget(targets.project, { heal: false });
  if (!isRecord(project)) throw new ConfigValidationError([{ path, reason: 'OBJECT_REQUIRED' }]);
  return { global, project: versionedConfig(project) };
}
export async function loadConfigLanguage(projectRoot = process.cwd(), options: Pick<ConfigLoadOptions, 'env' | 'platform'> = {}): Promise<Locale | undefined> {
  const { global, project } = await presentationLayers(projectRoot, options, 'language');
  const language = Object.hasOwn(project, 'language') ? project['language'] : global?.['language'];
  return language === undefined ? undefined : CORE_SCHEMA.shape.language.parse(language);
}
/** K3: the one config key whose effective value is a floor union of the layers (surfaces and the config engine name it through this). */
export const AGENT_ENVIRONMENT_KEY = 'cli.agentEnvironment';
/** An indexed path of that key: it always means the written layer's own array (never an effective position). */
export const isAgentEnvironmentIndex = (keyPath: string) => keyPath.startsWith(`${AGENT_ENVIRONMENT_KEY}.`);
const agentList = (layer: unknown) => isRecord(layer) && isRecord(layer['cli']) && Object.hasOwn(layer['cli'], 'agentEnvironment') ? layer['cli']['agentEnvironment'] : undefined;
const agentNames = (layer: unknown) => { const value = agentList(layer); return value === undefined ? undefined : CORE_SCHEMA.shape.cli.safeParse({ agentEnvironment: value }).data?.agentEnvironment; };
/** K3 (owner 2026-11-27): the one effective `cli.agentEnvironment` of every reader. The installation layer's list when it is set (an empty one
 * too), else the packaged default, is a floor; a project layer only adds names (floor first, de-duplicated). An invalid layer list adds nothing
 * (an invalid installation list leaves the default floor), so the floor never depends on what a project file can break. */
/** Whether a layer sets a VALID marker list: the one test the floor itself applies (an invalid list counts as absent). */
export const agentEnvironmentInLayer = (layer: unknown) => agentNames(layer) !== undefined;
export function agentEnvironmentFloor(global: unknown, project: unknown): string[] {
  return [...new Set([...agentNames(global) ?? CORE_SCHEMA.shape.cli.parse({}).agentEnvironment, ...agentNames(project) ?? []])];
}
/** M1: a present `cli` that is not an object, or a present null list, is invalid (as in the full load), never an absent list taking the default. */
function assertAgentSection(layer: JsonRecord | null): void {
  if (!layer || !Object.hasOwn(layer, 'cli')) return;
  if (!isRecord(layer['cli'])) throw new ConfigValidationError([{ path: 'cli', reason: 'OBJECT_REQUIRED' }]);
  if (Object.hasOwn(layer['cli'], 'agentEnvironment') && layer['cli']['agentEnvironment'] === null) CORE_SCHEMA.shape.cli.parse({ agentEnvironment: null });
}
/** INIT-D7, presentation only like the language: the host's `cli.agentEnvironment` through the same layer readers (no healing, secrets or locks)
 * and the composed config's floor; an unreadable project file adds nothing. Absent in both layers stays absent so the caller uses the default.
 * A malformed section or a `null` list throws; another invalid installation list falls back to the default floor plus the project's names;
 * an unreadable installation file is reported through `onWarning` (CONFIG_GLOBAL_CORRUPT), as in the full load. */
export async function loadConfigAgentEnvironment(projectRoot = process.cwd(), options: Pick<ConfigLoadOptions, 'env' | 'platform' | 'onWarning'> = {}): Promise<readonly string[] | undefined> {
  // The fallback re-reads the installation file the first read already reported, so it reports nothing twice.
  const { global, project } = await presentationLayers(projectRoot, options, 'cli')
    .catch(async () => ({ global: await loadGlobalConfig({ ...options, onWarning: () => undefined }), project: null }));
  assertAgentSection(global); assertAgentSection(project);
  const installed = agentList(global);
  return installed === undefined && agentList(project) === undefined ? undefined : agentEnvironmentFloor(global, project);
}
/** alpha.60 C, presentation only like the language: the `terminal` section (project keys over installation keys), the configured language and
 * the data root, for the launch shell's decision to draw before the host loads. No registration, secrets, healing or locks: never execution
 * config (the terminal itself still loads and validates the whole configuration). */
export async function loadConfigTerminalLaunch(projectRoot = process.cwd(), options: Pick<ConfigLoadOptions, 'env' | 'platform'> = {}) {
  const { global, project } = await presentationLayers(projectRoot, options, 'terminal'), pick = (key: string) => Object.hasOwn(project, key) ? project[key] : global?.[key];
  const section = (layer: JsonRecord | null) => isRecord(layer?.['terminal']) ? layer['terminal'] : {}, layout = pick('layout');
  const root = isRecord(layout) && typeof layout['root'] === 'string' ? layout['root'] : undefined, language = pick('language');
  return { terminal: { ...section(global), ...section(project) } as JsonRecord, language: typeof language === 'string' ? language : undefined,
    dataRoot: resolveProductLayout({ projectRoot: resolve(projectRoot), ...(root ? { root } : {}), platform: (options.platform ?? process.platform) === 'win32' ? 'win32' : 'posix' }).root };
}
export async function loadConfig(projectRoot = process.cwd(), options: ConfigLoadOptions = {}): Promise<ResolvedConfig> {
  return loadResolved(projectRoot, options);
}
type Targets = Awaited<ReturnType<typeof configTargets>>;
interface Documents { targets: Targets; global: JsonRead; project: JsonRead }
/** The document adapter and effective validators consume the same authored bytes. */
export async function readConfigDocuments(projectRoot: string, options: ConfigLoadOptions, effective?: DeckentConfig) {
  const targets = await configTargets(projectRoot, options);
  const global = await readConfigTarget(targets.global);
  const project = !targets.project || targets.shared ? { kind: 'absent' as const } : await readConfigTarget(targets.project);
  const documents = { targets, global, project };
  const resolved = effective ?? await loadResolved(projectRoot, { ...options, force: true, heal: false }, documents);
  return { ...documents, resolved };
}
async function loadResolved(projectRoot: string, options: ConfigLoadOptions, documents?: Documents): Promise<ResolvedConfig> {
  options.signal?.throwIfAborted();
  const endTiming = beginTimingRead('config'); let cacheOutcome: 'hit' | 'miss' | 'forced' = options.force || envValue(options.env ?? process.env, 'DECKENT_CONFIG_RELOAD') === '1' ? 'forced' : 'miss';
  try {
  const root = resolve(projectRoot), env = { ...(options.env ?? process.env) };
  const platform = options.platform ?? process.platform;
  const admission = options.pendingBootstrap === 'config-settled' && options.heal === false ? 'config-settled' : 'none', hold = options.restoreHold ?? 'refuse';
  const bootstrap = options.globalOnly ? undefined : await inspectInstallationBootstrap(root, admission, hold);
  const targets = documents?.targets ?? await configTargets(root, { ...options, env, platform });
  const globalPath = targets.global.path;
  const checkHold = async (dataRoot: string) => { if (options.uninstallHold !== 'admit' || options.heal !== false) await assertNoUninstallHold(dataRoot); };
  await checkHold(dirname(globalPath));
  const layout = resolveProductLayout({ projectRoot: root, platform: platform === 'win32' ? 'win32' : 'posix' });
  const projectPath = productResourcePath(layout, 'config');
  const stamps = JSON.stringify(targets);
  // Only documented noncredential inputs participate; package auth validators run on cache hits too.
  const key = digestText(JSON.stringify([root, platform, [...new Set([...ENVIRONMENT_KEYS, ...CONFIG_ENVIRONMENT_KEYS])].map(name => [name, env[name]]), stamps, bootstrap?.generation ?? null,
    configRegistryGeneration(), options.globalOnly ?? false, options.heal ?? true, options.requireValidGlobal ?? false, options.locale]));
  const identityOnly = options.globalOnly && Object.hasOwn(options, GLOBAL_WRITE_IDENTITY);
  const cached = identityOnly || options.force || envValue(env, 'DECKENT_CONFIG_RELOAD') === '1' ? undefined : cache.get(key);
  if (cached) {
    cacheOutcome = 'hit';
    for (const section of configSections().values()) section.options.validateEffective?.(cached.value, env);
    cached.warnings.forEach(w => options.onWarning?.(w));
    if (bootstrap) await assertInstallationBootstrap(root, bootstrap, admission, hold);
    await checkHold(cached.value.productLayout.root);
    return cached.value; }
  const warnings: ConfigWarning[] = [];
  const global = await readGlobalConfig(targets.global, { ...options, env, platform, onWarning: w => warnings.push(w) }, documents?.global) ?? {};
  const recoveryLocale = options.locale ?? resolveLocale(undefined, env);
  const project: unknown = !targets.project || targets.shared ? {} : await readProjectTarget(targets.project, {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.heal === undefined ? {} : { heal: options.heal }),
    ...(bootstrap ? { beforeHeal: () => assertInstallationBootstrap(root, bootstrap, admission, hold) } : {}),
    locale: recoveryLocale,
    onWarning: warning => warnings.push(warning),
    onHeal: path => warnings.push({ code: 'CONFIG_HEALED', path, message: t('config.corrupt', { path }, recoveryLocale) }),
  }, documents?.project);
  if (!isRecord(project)) throw new ConfigValidationError([{ path: projectPath, reason: 'OBJECT_REQUIRED' }]);
  const normalizedProject = versionedConfig(project, warning => warnings.push(warning), resolveLocale(undefined, env));
  // Check each authored layer even if a clean later layer would hide its forbidden reference.
  assertConfigSecretPolicies(global, resolveLocale(undefined, env));
  assertConfigSecretPolicies(normalizedProject, resolveLocale(undefined, env));
  // SEC-3 (F33): only the installation layer may name an installation secret; a project file is someone else's commit.
  assertProjectLayerSecretReferences(normalizedProject, resolveLocale(undefined, env));
  for (const [name, section] of configSections()) section.options.validateLayers?.(global[name], normalizedProject[name]);
  // A global overlay may rely on required siblings in the project. Keep the installation's own location and identity
  // independent of that project. The writer checks both complete layers together before publishing anything.
  const installation = identityOnly ? Object.fromEntries(Object.entries(global).filter(([key]) =>
    ['schema_version', 'layout', 'installation', 'company', 'configFile', 'identity'].includes(key))) : global;
  const layered = mergeConfigLayers(installation, normalizedProject);
  const effective = applyConfigEnvironment(layered, env);
  const locale: Locale = resolveLocale(undefined, env, effective.language);
  const repair = Object.hasOwn(options, MODEL_ROLE_REPAIR);
  let checked;
  try { checked = validateConfigSource(effective, locale, repair); }
  catch (error) {
    if (error instanceof ConfigValidationError) throw new ConfigValidationError(error.issues, locale, Object.fromEntries(error.issues.map(issue => [issue.path,
      Object.hasOwn(normalizedProject, issue.path.split('.')[0]!) ? projectPath : Object.hasOwn(global, issue.path.split('.')[0]!) ? globalPath : projectPath])));
    throw error;
  }
  warnings.push(...checked.warnings);
  const recommended = getSystemProfile().recommendedMaxWorkers;
  if (typeof effective.max_workers === 'number' && effective.max_workers > recommended) warnings.push({ code: 'CONFIG_WORKER_PRESSURE', path: 'max_workers', message: t('config.workers', { workers: effective.max_workers, recommended }, locale) });
  // SECRET-K1: the one production resolver (explicit resolver > configured backend > environment), chosen from the validated, unresolved config.
  const resolver = configuredSecretResolver({ ...checked.config, projectRoot: root }, { secretResolver: options.secretResolver, env, platform });
  const secrets = await resolveConfigSecrets(checked.config, resolver, name => warnings.push({ code: 'CONFIG_SECRET_UNRESOLVED', path: name, message: t('config.secretMissing', { key: name }, locale) }));
  let productLayout: ProductLayout;
  try {
    const bootstrapConfigPath = options.globalOnly ? globalPath : projectPath;
    productLayout = resolveProductLayout({ projectRoot: root, root: checked.config.layout.root ?? (options.globalOnly ? dirname(globalPath) : layout.root),
      platform: platform === 'win32' ? 'win32' : 'posix', bootstrapConfigPath, resources: checked.config.layout.resources });
  } catch (error) {
    if (error instanceof LayoutError) throw new ConfigValidationError([{ path: 'layout', reason: error.code }], locale);
    throw error;
  }
  await checkHold(productLayout.root);
  // K3: after validation, so each layer keeps its own bound and a long union never refuses a load that worked before.
  const cli = { ...secrets.config.cli, agentEnvironment: agentEnvironmentFloor(global, normalizedProject) };
  const value: ResolvedConfig = { ...secrets.config, cli, projectRoot: root, productLayout, secretPaths: secrets.secretPaths };
  bindConfigKnownSecrets(value, secrets.knownSecrets);
  freezeResolved(value);
  for (const section of configSections().values()) section.options.validateEffective?.(value, env);
  warnings.forEach(w => options.onWarning?.(w));
  const cacheable = !identityOnly && !documents && !repair && secrets.references.length === 0
    && JSON.stringify(await configTargets(root, { ...options, env, platform })) === stamps;
  if (bootstrap) await assertInstallationBootstrap(root, bootstrap, admission, hold);
  if (cacheable) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(key, { value, warnings: structuredClone(warnings) });
  }
  return value;
  } finally { endTiming?.(cacheOutcome); }
}
