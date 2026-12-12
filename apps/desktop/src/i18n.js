import en from '@catalogs/en/desktop.json';
import tr from '@catalogs/tr/desktop.json';

const catalogs = { en, tr };
/** The person's language when the catalogs have it (Turkish or English), English otherwise. */
export const locale = (globalThis.navigator?.language ?? 'en').toLowerCase().startsWith('tr') ? 'tr' : 'en';
/** The shared catalog line with `{name}` parameters filled in; a missing key shows itself rather than a guess. */
export function t(key, params = {}) {
  const line = catalogs[locale][key] ?? catalogs.en[key] ?? key;
  return line.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
}
