import { desktopLocale, desktopText } from '@deckent/desktop';

/** The installation's configured language first (once the service is found), then the window's language; English otherwise. */
export const localeFor = installationLanguage => desktopLocale(installationLanguage, globalThis.navigator?.language);
/** The shared catalog line in `locale` with its parameters filled in; a missing key shows itself rather than a guess. */
export const textFor = locale => (key, params = {}) => desktopText(key, locale, params);
