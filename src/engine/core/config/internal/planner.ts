import { ConfigValidationError, mergeConfigLayers, validateConfig, applyConfigEnvironment, configSections, assertProjectLayerSecretReferences } from '#platform/index.js';
import { isRecord, assertSafeKeys } from '#platform/index.js';
import { ConfigApplicationError, type ConfigSnapshot, type ConfigWriteInput } from './contract.js';
import { definitionFor, configPath } from './registry.js';
import { validateAuthoredConfigOverlay, assertConfigJsonValue } from './overlay.js';
/** Pure authored-document update. Registry validates the path; full schemas validate the resulting document. */
export function planConfigChange(document: Record<string, unknown>, keyPath: string, value: unknown, unset: boolean): Record<string, unknown> {
  const path = configPath(keyPath);
  if (path[0] === 'secrets') throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
  const { definition } = definitionFor(keyPath); if (!unset) assertConfigJsonValue(value, keyPath); assertSafeKeys(value);
  const next = structuredClone(document); let target: Record<string, unknown> | unknown[] = next;
  const index = (array: unknown[], part: string, append: boolean) => {
    if (!/^(0|[1-9]\d*)$/.test(part)) throw new ConfigApplicationError('CONFIG_ARRAY_INDEX_INVALID');
    const position = Number(part);
    if (!Number.isSafeInteger(position) || position < 0 || position > array.length || !append && position === array.length) throw new ConfigApplicationError('CONFIG_ARRAY_INDEX_INVALID');
    return position;
  };
  let onlyLeaf = path.length > 1;
  for (const part of path.slice(0, -1)) {
    const property = Array.isArray(target) ? index(target, part, false) : part;
    const parent = target as Record<string | number, unknown>, item = parent[property];
    if (item === undefined || item === null) { if (unset) return next; parent[property] = {}; }
    if (!isRecord(parent[property]) && !Array.isArray(parent[property])) throw new ConfigApplicationError('CONFIG_KEY_NOT_OBJECT');
    target = parent[property] as Record<string, unknown> | unknown[];
    if (unset && (Array.isArray(target) || Object.keys(target).length !== 1)) onlyLeaf = false;
  }
  const last = path.at(-1)!;
  if (Array.isArray(target)) { const position = index(target, last, !unset); if (unset) target.splice(position, 1); else target[position] = structuredClone(value); }
  else if (!unset) target[last] = structuredClone(value);
  else if (Object.hasOwn(target, last)) {
    delete target[last];
    // The last leaf of a sparse overlay must not leave a section that requires siblings of its own.
    const root = path[0]!;
    if (onlyLeaf && !definition.schema.safeParse(document[root]).success) delete next[root];
  }
  validateAuthoredConfigOverlay(next); return next;
}
export function validateConfigLayers(snapshot: ConfigSnapshot, document = snapshot.document) {
  const installation = snapshot.oneFile || snapshot.layer === 'global';
  const global = installation ? document : snapshot.global, project = installation ? snapshot.project : document;
  for (const [key, section] of configSections()) section.options.validateLayers?.(global[key], project[key]);
  validateAuthoredConfigOverlay(global); validateAuthoredConfigOverlay(project);
  // SEC-3 (F33): a project-layer `$DECK:` reference is refused at write time, before the file is written (load refuses it too).
  assertProjectLayerSecretReferences(project);
  const checked = validateConfig(applyConfigEnvironment(mergeConfigLayers(global, project), snapshot.env));
  for (const section of configSections().values()) section.options.validateEffective?.(checked.config, snapshot.env);
  return checked;
}
/** A written value that its siblings refuse, not its own schema: the refusal also names the parent setting that holds them all and the one command that writes it. */
export function jointConfigRefusal(error: unknown, input: Pick<ConfigWriteInput, 'keyPath' | 'layer'>): unknown {
  if (!(error instanceof ConfigValidationError)) return error;
  const own = configPath(input.keyPath), paths = error.issues.map(issue => issue.path.split('.'));
  let shared = own.length - 1;
  for (const path of paths) shared = Math.min(shared, own.findIndex((part, index) => part !== path[index]));
  // The key itself (no difference: -1) or an ancestor as a whole at fault says nothing about siblings.
  if (shared < 1 || paths.some(path => path.length <= shared)) return error;
  return new ConfigValidationError(error.issues, undefined, {}, { key: own.slice(0, shared).join('.'), global: input.layer === 'global' });
}
