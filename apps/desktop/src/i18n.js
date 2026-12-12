import { desktopLocale, desktopText } from '@deckent/desktop';

/** The person's language when the catalogs have it (Turkish or English), English otherwise. */
export const locale = desktopLocale(undefined, globalThis.navigator?.language);
/** The shared catalog line with its parameters filled in; a missing key shows itself rather than a guess. */
export const t = (key, params = {}) => desktopText(key, locale, params);
