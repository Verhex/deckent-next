import { loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { admittedToolchains, imageToolchainProfiles, assessToolchain, buildToolchainCurrencyReport, toolchainCatalog,
  type LatestLookup, type ToolchainAdmissionSource, type ToolchainCurrencyReport } from '#engine/index.js';
import { fetchNpmLatestVersion, nativeDockerCredential, NpmRegistryError, type NpmLatestVersion, type NpmLatestVersionInput } from '#adapters/index.js';

export type NpmLatestVersionFetcher = (input: NpmLatestVersionInput) => Promise<NpmLatestVersion>;
/** Owner 114 (2026-11-08 custody data): a CLI whose login may not be used in Docker; a CLI the adapter catalog does not list stays counted. */
export const dockerLoginClosed = (provider: string) => { try { return nativeDockerCredential(provider as Parameters<typeof nativeDockerCredential>[0]) === 'prohibited'; } catch { return false; } };
/** Owner 114 option 0: the pins whose kind runs its image, the only ones the refresh builds and re-pins; the report itself keeps every admitted pin. */
export const imagePins = (config: ToolchainAdmissionSource) => imageToolchainProfiles(config, dockerLoginClosed);
export const nativeCliUpdateCommand = (provider: string) => toolchainCatalog.providers[provider]?.update.split(' ');

/** Doctor's read of the same image pins (`--toolchains`): never heals the configuration. */
export const inspectConfiguredToolchainImagePins = async (projectRoot: string, options: ConfigLoadOptions = {}) => imagePins(await loadConfig(projectRoot, { ...options, heal: false }));
/** The public read (CLI, MCP, SDK as `inspectConfiguredToolchainCurrency`): HEAD's signature, loaded by its own root and options. */
export const inspectProjectToolchainCurrency = (projectRoot: string, options: ConfigLoadOptions = {}, fetcher: NpmLatestVersionFetcher = fetchNpmLatestVersion): Promise<ToolchainCurrencyReport> =>
  inspectConfiguredToolchainCurrency(projectRoot, options, fetcher);
/** Read-only currency report. Network is used only when `toolchains.currency.mode` is `report`, one bounded request per npm package;
 * failures become `unknown-offline` with a reason code. Nothing is activated, rebuilt or updated. `loaded` (owner 114, composition only): the update passes
 * the configuration it already read, so its report and its image pins come from one read; the barrel exports `inspectProjectToolchainCurrency` instead. */
export async function inspectConfiguredToolchainCurrency(projectRoot: string, options: ConfigLoadOptions = {},
  fetcher: NpmLatestVersionFetcher = fetchNpmLatestVersion, loaded?: Awaited<ReturnType<typeof loadConfig>>): Promise<ToolchainCurrencyReport> {
  const config = loaded ?? await loadConfig(projectRoot, options);
  const policy = config.toolchains.currency;
  const admitted = admittedToolchains(config);
  const lookups = new Map<string, Promise<LatestLookup>>();
  const lookup = (pkg: string): Promise<LatestLookup> => {
    const cached = lookups.get(pkg); if (cached) return cached;
    const pending: Promise<LatestLookup> = policy.mode !== 'report' ? Promise.resolve({ kind: 'disabled' })
      : fetcher({ endpoint: policy.registryEndpoint, package: pkg, timeoutMs: policy.timeoutMs, responseMaxBytes: policy.responseMaxBytes })
        .then((published): LatestLookup => ({ kind: 'published', published }),
          (error: unknown): LatestLookup => ({ kind: 'unavailable', reason: error instanceof NpmRegistryError ? error.code : 'NPM_REGISTRY_UNAVAILABLE' }));
    lookups.set(pkg, pending); return pending;
  };
  const entries = await Promise.all(Object.entries(toolchainCatalog.providers).map(async ([provider, mechanism]) => {
    const own = admitted.filter(item => item.provider === provider);
    const outcome: LatestLookup = mechanism.mechanism === 'npm' && own.length ? await lookup(mechanism.package) : mechanism.mechanism === 'npm' ? { kind: 'disabled' } : { kind: 'unsupported' };
    return assessToolchain(provider, own, outcome);
  }));
  return buildToolchainCurrencyReport({ measuredAt: new Date().toISOString(), mode: policy.mode,
    registryEndpoint: policy.mode !== 'report' ? null : policy.registryEndpoint, entries });
}
