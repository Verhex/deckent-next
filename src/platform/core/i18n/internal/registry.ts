import { NODE_ENGINE_FLOOR_TEXT } from '#platform/core/common/index.js';
import { createMessageRegistry, registryText } from './catalog.js';
import { families } from './families.js';
import identicalMessages from './identical-messages.json' with { type: 'json' };
import type { Locale, Params } from './types.js';

export { createMessageRegistry } from './catalog.js';
export const MESSAGE_REGISTRY = createMessageRegistry(families, {
  'error.node_version_low': { floor: NODE_ENGINE_FLOOR_TEXT },
}, identicalMessages);
export const MESSAGE_KEYS = MESSAGE_REGISTRY.keys;
/** A key held as data; omitted params keep the raw template, missing keys return undefined. */
export function messageText(key: string, locale: Locale, params?: Params): string | undefined {
  return registryText(MESSAGE_REGISTRY, key, locale, params);
}
