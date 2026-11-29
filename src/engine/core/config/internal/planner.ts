import { mergeConfigLayers, validateConfig, applyConfigEnvironment, configSections, assertProjectLayerSecretReferences, createDefaultConfig, PROJECT_IGNORED_INSTALLATION_PATH } from '#platform/index.js';
import { isDeepStrictEqual } from 'node:util';
import { isRecord, assertSafeKeys, deepMerge } from '#platform/index.js';
import { ConfigApplicationError, type ConfigSnapshot } from './contract.js';
import { definitionFor, configPath } from './registry.js';
import { validateAuthoredConfigOverlay, assertConfigJsonValue } from './overlay.js';
/** Pure authored-document update. Registry validates the path; full schemas validate the resulting document. */
export function planConfigChange(document: Record<string, unknown>, keyPath: string, value: unknown, unset: boolean): Record<string, unknown> {
  const path = configPath(keyPath);
  if (path[0] === 'secrets') throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
  definitionFor(keyPath); if (!unset) assertConfigJsonValue(value, keyPath); assertSafeKeys(value);
  const next = structuredClone(document); let target: Record<string, unknown> | unknown[] = next;
  const index = (array: unknown[], part: string, append: boolean) => {
    if (!/^(0|[1-9]\d*)$/.test(part)) throw new ConfigApplicationError('CONFIG_ARRAY_INDEX_INVALID');
    const position = Number(part);
    if (!Number.isSafeInteger(position) || position < 0 || position > array.length || !append && position === array.length) throw new ConfigApplicationError('CONFIG_ARRAY_INDEX_INVALID');
    return position;
  };
  for (const part of path.slice(0, -1)) {
    const property = Array.isArray(target) ? index(target, part, false) : part;
    const parent = target as Record<string | number, unknown>, item = parent[property];
    if (item === undefined || item === null) { if (unset) return next; parent[property] = {}; }
    if (!isRecord(parent[property]) && !Array.isArray(parent[property])) throw new ConfigApplicationError('CONFIG_KEY_NOT_OBJECT');
    target = parent[property] as Record<string, unknown> | unknown[];
  }
  const last = path.at(-1)!;
  if (Array.isArray(target)) { const position = index(target, last, !unset); if (unset) target.splice(position, 1); else target[position] = structuredClone(value); }
  else if (unset) delete target[last]; else target[last] = structuredClone(value);
  validateAuthoredConfigOverlay(next); return next;
}
/** The two layers the config loader composes once `document` replaces the written one. One file for both layers is read once, as the
 * installation layer, so its project layer is empty whichever layer the write names. */
export function configLayersOf(snapshot: ConfigSnapshot, document = snapshot.document): { global: Record<string, unknown>; project: Record<string, unknown> } {
  return snapshot.oneFile ? { global: document, project: {} } : snapshot.layer === 'global' ? { global: document, project: snapshot.project } : { global: snapshot.global, project: document };
}
/** What a write changes, leaf by leaf over the keys of either side (arrays element by element, so an unchanged element is not a change); a
 * removed leaf carries the value it had, so removing a value is checked like setting it. Undefined: nothing changed. */
function changedLeaves(before: unknown, after: unknown): unknown {
  if (isDeepStrictEqual(before, after)) return undefined;
  if (isRecord(before) && isRecord(after)) return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap(key => { const leaf = changedLeaves(before[key], after[key]); return leaf === undefined ? [] : [[key, leaf]]; }));
  if (Array.isArray(before) && Array.isArray(after)) return Array.from({ length: Math.max(before.length, after.length) }, (_, index) => changedLeaves(before[index], after[index]))
    .filter(leaf => leaf !== undefined);
  return after === undefined ? before : after;
}
/** One shared file written through its project address keeps the installation's own package-store limit: the merge ignores a project value of
 * it (mergeConfigLayers), so the planned file keeps the value it had. Any other write is returned as planned. */
export function projectAddressedDocument(snapshot: ConfigSnapshot, document: Record<string, unknown>): Record<string, unknown> {
  if (!snapshot.oneFile || snapshot.layer !== 'project') return document;
  const [name, key] = PROJECT_IGNORED_INSTALLATION_PATH, before = snapshot.document[name], after = document[name];
  const had = isRecord(before) && Object.hasOwn(before, key);
  if (isDeepStrictEqual(had ? before[key] : undefined, isRecord(after) ? after[key] : undefined)) return document;
  const kept: Record<string, unknown> = isRecord(after) ? { ...after } : {};
  if (had) kept[key] = before[key]; else delete kept[key];
  return { ...document, [name]: kept };
}
export function validateConfigLayers(snapshot: ConfigSnapshot, document = snapshot.document) {
  const { global, project } = configLayersOf(snapshot, document);
  // SF (lead 2026-11-29): a write addressed to the project layer of one shared file keeps the project-layer checks on what it changes, against the
  // file as it was, so it never sets, removes or widens an installation value; values already in the file are the installation layer's.
  const asked = snapshot.oneFile && snapshot.layer === 'project';
  if (!asked) for (const [key, section] of configSections()) section.options.validateLayers?.(global[key], project[key]);
  else {
    let defaults: Record<string, unknown> | undefined;
    for (const [key, section] of configSections()) {
      const before = snapshot.document[key], after = document[key], leaves = changedLeaves(before, after);
      if (!section.options.validateLayers || leaves === undefined) continue;
      const holds = (value: unknown) => { try { section.options.validateLayers!(before, value); return true; } catch { return false; } };
      // A section the project layer could hold as it stood is judged whole: every changed leaf is in it; a removed section by the default that
      // then applies, or, with none, as an empty section (removing an installation bound is refused with the section's own code). A section
      // already holding installation-only values is judged by the changed leaves over the unchanged keys a project layer may hold there.
      if (holds(before)) section.options.validateLayers(before, after !== undefined ? after : (defaults ??= createDefaultConfig())[key] ?? {});
      else section.options.validateLayers(before, isRecord(before) && isRecord(leaves)
        ? deepMerge(Object.fromEntries(Object.entries(before).filter(([name, value]) => !Object.hasOwn(leaves, name) && holds({ [name]: value }))), leaves) : leaves);
    }
  }
  validateAuthoredConfigOverlay(global); validateAuthoredConfigOverlay(project);
  // SEC-3 (F33): a project-layer `$DECK:` reference is refused at write time, before the file is written (load refuses it too). Through the
  // project address of one shared file: the values a write sets and the values it removes or replaces.
  if (!asked) assertProjectLayerSecretReferences(project);
  else for (const leaves of [changedLeaves(snapshot.document, document), changedLeaves(document, snapshot.document)])
    assertProjectLayerSecretReferences(leaves as Record<string, unknown> | undefined ?? {});
  const checked = validateConfig(applyConfigEnvironment(mergeConfigLayers(global, project), snapshot.env));
  for (const section of configSections().values()) section.options.validateEffective?.(checked.config, snapshot.env);
  return checked;
}
