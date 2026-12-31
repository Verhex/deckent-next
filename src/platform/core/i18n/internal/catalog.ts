import { LOCALES, type Catalog, type Locale, type MessageFamily, type MessageRegistry, type Params } from './types.js';

const placeholders = (value: string) => [...new Set([...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort().join(',');
/** The same constructor validates production catalogs and extension catalogs. No mutation authority escapes. */
export function createMessageRegistry(input: readonly MessageFamily[], defaults: Readonly<Record<string, Params>> = {}, identical: readonly string[] = []): MessageRegistry {
  const catalogs: Record<string, Record<string, string>> = { en: Object.create(null) as Record<string, string>, tr: Object.create(null) as Record<string, string> };
  const allowed = new Set(identical);
  for (const family of input) {
    const keys = Object.keys(family.en).sort();
    if (keys.join('\0') !== Object.keys(family.tr).sort().join('\0')) throw new Error('I18N_KEY_PARITY');
    for (const key of keys) {
      if (placeholders(family.en[key]!) !== placeholders(family.tr[key]!)) throw new Error(`I18N_PLACEHOLDER_PARITY:${key}`);
      if (family.en[key] === family.tr[key] && !allowed.has(key)) throw new Error(`I18N_TRANSLATION_REQUIRED:${key}`);
      for (const locale of LOCALES) {
        if (Object.hasOwn(catalogs[locale]!, key)) throw new Error(`I18N_DUPLICATE:${key}`);
        const value = family[locale][key]!;
        if (!value.trim() || value.includes('\u001b')) throw new Error(`I18N_INVALID_VALUE:${key}`);
        catalogs[locale]![key] = value;
      }
    }
  }
  const parameters = Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, Object.freeze({ ...value })]));
  return Object.freeze({ catalogs: Object.freeze({ en: Object.freeze(catalogs['en']!) as Catalog, tr: Object.freeze(catalogs['tr']!) as Catalog }),
    keys: Object.freeze(Object.keys(catalogs['en']!).sort()), defaultParams: Object.freeze(parameters) });
}
/** A key held as data in one registry; omitted params keep the raw template, missing keys return undefined. */
export function registryText(registry: MessageRegistry, key: string, locale: Locale, params?: Params): string | undefined {
  const catalog = registry.catalogs[locale === 'tr' ? 'tr' : 'en'];
  if (!Object.hasOwn(catalog, key)) return undefined;
  if (params === undefined) return catalog[key];
  const effective = { ...registry.defaultParams[key], ...params };
  return fillTemplate(catalog[key]!, effective);
}
/** Only command arguments carry the sh_ prefix. The same parameter in surrounding prose stays literal. */
export function fillTemplate(template: string, values: Params): string {
  return template.replace(/\{(sh_)?(\w+)\}/gu, (token, shell, name: string) => {
    if (!Object.hasOwn(values, name) || values[name] == null) return token;
    const value = String(values[name]);
    return shell ? shellWord(value) : value;
  });
}
/** A single POSIX argument, with the same bare characters as the Desktop shell tag. */
export const shellWord = (value: string) => /^[A-Za-z0-9._:/@=-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
export const shellCommand = (argv: readonly string[]) => argv.map(shellWord).join(' ');
/** A flag and its value for a shown command: a value that starts with `-` is joined (`--scope=-ops`), because a separate one reads as a flag. */
export const flagWords = (flag: string, value: string): string[] => value.startsWith('-') ? [`${flag}=${value}`] : [flag, value];
