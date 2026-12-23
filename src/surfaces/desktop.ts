// The Desktop window's renderer entry: browser-safe, desktop texts and pure policy semantics. Only apps/ consumes it (guards.desktopRenderer).
import { desktopMessageText, resolveLocale, type Locale, type Params } from '#platform/core/i18n/desktop/index.js';
export { shellCommand, workReply } from '#platform/core/i18n/desktop/index.js';
export { isRunInspectionRefusal, turnWorkEvidence, proposalCommandSeed, proposalCommandId } from '#domain/index.js';

export type { Locale, Params };
/** The installation's configured language first, then the window's language, English otherwise. */
export function desktopLocale(installationLanguage: string | undefined, windowLanguage: string | undefined): Locale {
  return resolveLocale(installationLanguage, windowLanguage === undefined ? {} : { LANG: windowLanguage });
}
/** The shared catalog line; a key outside the desktop family shows itself rather than a guess. */
export function desktopText(key: string, locale: Locale, params: Params = {}): string {
  return desktopMessageText(key, locale, params) ?? key;
}
