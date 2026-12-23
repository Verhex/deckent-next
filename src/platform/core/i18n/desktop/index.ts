// The Desktop window's own door into this unit: only the desktop family, the shared registry constructor and locale
// precedence, with no other catalog and no Node built-in, so the renderer bundle carries a few kilobytes of text.
import en from '../locales/en/desktop.json' with { type: 'json' };
import tr from '../locales/tr/desktop.json' with { type: 'json' };
import identicalMessages from '../internal/identical-messages.json' with { type: 'json' };
import { createMessageRegistry, registryText } from '../internal/catalog.js';
import type { Locale, Params } from '../internal/types.js';

export { workReply } from '../internal/work-reply.js';
export { shellCommand } from '../internal/catalog.js';
export { resolveLocale } from '../internal/resolve-locale.js';
export type { Locale, Params } from '../internal/types.js';
export const DESKTOP_MESSAGE_REGISTRY = createMessageRegistry([{ en, tr }], {}, identicalMessages);
/** A desktop key's text; a key outside the desktop family returns undefined. */
export function desktopMessageText(key: string, locale: Locale, params?: Params): string | undefined {
  return registryText(DESKTOP_MESSAGE_REGISTRY, key, locale, params);
}
