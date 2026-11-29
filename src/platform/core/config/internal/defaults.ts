import { freezeConfigDefault } from '#platform/core/config-fields/index.js';
import { CORE_SCHEMA, configSections, configRegistryGeneration, type DeckentConfig } from './schema.js';
import { deepMerge, isRecord, type JsonRecord } from '#platform/core/utils/index.js';
import { validateStandardSchemaSync } from '#platform/core/validate/index.js';

let generation = -1, memo: DeckentConfig;
/** Independent deep copies; registry additions invalidate the private frozen defaults. */
export function createDefaultConfig(): DeckentConfig {
  const current = configRegistryGeneration();
  if (generation === current) return structuredClone(memo);
  const defaults: DeckentConfig = CORE_SCHEMA.parse({});
  for (const [name, { schema }] of configSections()) {
    const parsed = validateStandardSchemaSync(schema, {});
    if (parsed.status === 'valid') defaults[name] = structuredClone(parsed.value);
  }
  memo = freezeConfigDefault(structuredClone(defaults)); generation = current;
  return structuredClone(memo);
}

/** The installation setting a project layer never sets: one setting controls every writer of an installation's shared package store. */
export const PROJECT_IGNORED_INSTALLATION_PATH = ['installation', 'sealedPackageStoreMaxBytes'] as const;
/** Each authored layer as the merge reads it: the project layer without the installation's package-store limit, the global layer without
 * package allowances (a project's own consent). */
function layerViews(global: JsonRecord, project: JsonRecord) {
  const [name, key] = PROJECT_IGNORED_INSTALLATION_PATH, installation = project[name];
  const overlay = isRecord(installation) ? { ...project, [name]: { ...installation } } : project;
  if (overlay !== project) delete (overlay[name] as JsonRecord)[key];
  const tools = global['toolchains'];
  const base = isRecord(tools) ? { ...global, toolchains: { ...tools } } : global;
  if (base !== global) delete (base['toolchains'] as JsonRecord)['packageAllowances'];
  return { base, overlay };
}
/** Preserve derived-default absence until validation sees the effective service capacity. */
export function mergeConfigLayers(global: JsonRecord, project: JsonRecord): DeckentConfig {
  const defaults = createDefaultConfig();
  delete (defaults.runRuntime as Partial<DeckentConfig['runRuntime']>).maxConcurrentRuns;
  const { base, overlay } = layerViews(global, project);
  return deepMerge(deepMerge(defaults, base), overlay);
}
/** The two authored layers folded into one document by the same layer rules, without defaults (a backup restored into one shared file). */
export function foldConfigLayers(global: JsonRecord, project: JsonRecord): JsonRecord {
  const { base, overlay } = layerViews(global, project);
  return deepMerge(base, overlay);
}
