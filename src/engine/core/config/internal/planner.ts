import { mergeConfigLayers, validateConfig, applyConfigEnvironment, configSections, assertProjectLayerSecretReferences } from '#platform/index.js';
import { isDeepStrictEqual } from 'node:util';
import { isRecord, assertSafeKeys } from '#platform/index.js';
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
/** What `after` sets that `before` does not hold (records compared key by key, any other changed value whole); a removal sets nothing. */
function changedOverlay(before: unknown, after: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(after).flatMap(([key, value]) => {
    const old = isRecord(before) ? before[key] : undefined;
    return isDeepStrictEqual(old, value) ? [] : [[key, isRecord(old) && isRecord(value) ? changedOverlay(old, value) : value]];
  }));
}
export function validateConfigLayers(snapshot: ConfigSnapshot, document = snapshot.document) {
  const { global, project } = configLayersOf(snapshot, document);
  // SF (lead 2026-11-29): a write addressed to the project layer of one shared file keeps the project-layer checks on what it changes, against the
  // file as it was, so it never sets or widens an installation value; values already in the file are the installation layer's, as the loader reads them.
  const asked = snapshot.oneFile && snapshot.layer === 'project' ? changedOverlay(snapshot.document, document) : null;
  for (const [key, section] of configSections()) {
    const check = section.options.validateLayers;
    if (!check) continue;
    if (!asked) { check(global[key], project[key]); continue; }
    if (!Object.hasOwn(asked, key)) continue;
    // A changed part that is not a whole section value by itself is checked as the whole planned section.
    try { check(snapshot.document[key], asked[key]); } catch { check(snapshot.document[key], document[key]); }
  }
  validateAuthoredConfigOverlay(global); validateAuthoredConfigOverlay(project);
  // SEC-3 (F33): a project-layer `$DECK:` reference is refused at write time, before the file is written (load refuses it too).
  assertProjectLayerSecretReferences(asked ?? project);
  const checked = validateConfig(applyConfigEnvironment(mergeConfigLayers(global, project), snapshot.env));
  for (const section of configSections().values()) section.options.validateEffective?.(checked.config, snapshot.env);
  return checked;
}
