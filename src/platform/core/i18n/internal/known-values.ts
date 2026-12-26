import { t } from './t.js';
import type { Locale, Params } from './types.js';
/** A person never reads a raw placeholder: a value the failure does not carry (a recorded code read again, a bounded wire) is said to be unknown. `clean` runs last. */
export function withKnownValues<T extends { readonly message: string; readonly suggestion?: string } | undefined>(entry: T, params: Params, locale: Locale, clean = (text: string) => text): T {
  if (!entry) return entry;
  const values = Object.values(params).map(String);
  const fill = (text: string) => clean(text.replace(/\{\w+\}/gu, token => values.some(value => value.includes(token)) ? token : t('error.valueUnknown', {}, locale)));
  return { ...entry, message: fill(entry.message), ...(entry.suggestion !== undefined && { suggestion: fill(entry.suggestion) }) };
}
