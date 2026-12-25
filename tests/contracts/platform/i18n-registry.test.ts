import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { MESSAGE_REGISTRY, MESSAGE_KEYS, shellCommand, createMessageRegistry, messageText, redactSensitive, resolveLocale, t, LOCALES,
  type Locale, type MessageKey, type MessageFamily } from '../../../src/platform/index.js';
import { DESKTOP_MESSAGE_REGISTRY, desktopMessageText } from '../../../src/platform/core/i18n/desktop/index.js';

const unit = new URL('../../../src/platform/core/i18n/', import.meta.url);
const params = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]!.replace(/^sh_/u, '')))].sort();
describe('K2 catalog registry contract', () => {
  it('registers every bilingual catalog file with matching family and registry keys', async () => {
    const names = (await readdir(new URL('locales/en/', unit))).sort();
    expect((await readdir(new URL('locales/tr/', unit))).sort()).toEqual(names);
    const keys: string[] = [];
    for (const name of names) {
      const en = JSON.parse(await readFile(new URL(`locales/en/${name}`, unit), 'utf8')) as Record<string, string>;
      keys.push(...Object.keys(en));
    }
    expect(keys.sort()).toEqual(MESSAGE_KEYS); expect(new Set(keys).size).toBe(keys.length);
  });
  it('allows identical text only for the reviewed catalog inventory (the machine version format included)', async () => {
    const allowed = new Set(JSON.parse(await readFile(new URL('internal/identical-messages.json', unit), 'utf8')) as string[]);
    for (const key of MESSAGE_KEYS) if (MESSAGE_REGISTRY.catalogs.en[key] === MESSAGE_REGISTRY.catalogs.tr[key]) expect(allowed.has(key)).toBe(true);
    expect(() => createMessageRegistry([{ en: { new: 'unchanged' }, tr: { new: 'unchanged' } }])).toThrow('I18N_TRANSLATION_REQUIRED');
  });
  it('lists only keys whose English and Turkish text is still identical, once each (a translated key leaves the list)', async () => {
    const listed = JSON.parse(await readFile(new URL('internal/identical-messages.json', unit), 'utf8')) as string[];
    const stale = listed.filter(key => !(MESSAGE_KEYS as readonly string[]).includes(key)
      || MESSAGE_REGISTRY.catalogs.en[key as MessageKey] !== MESSAGE_REGISTRY.catalogs.tr[key as MessageKey]);
    expect(stale).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });
  it('rejects duplicate family keys and asymmetric locales before exposing a registry', () => {
    const family = { en: { label: 'Label' }, tr: { label: 'Etiket' } };
    expect(() => createMessageRegistry([family, family])).toThrow('I18N_DUPLICATE');
    expect(() => createMessageRegistry([{ en: { label: 'Label' }, tr: {} }])).toThrow('I18N_KEY_PARITY');
  });
  it('rejects mismatched placeholders, empty messages and control sequences', () => {
    for (const family of [{ en: { label: '{name}' }, tr: { label: '{other}' } },
      { en: { label: '' }, tr: { label: 'Dolu' } }, { en: { label: '\u001b[31mColor' }, tr: { label: 'Renk' } }]) {
      expect(() => createMessageRegistry([family])).toThrow();
    }
  });
  it('deeply freezes registry authority and makes independent copies of supplied data/defaults', () => {
    const family: MessageFamily = { en: { label: 'Label {name}' }, tr: { label: 'Etiket {name}' } };
    const defaults = { label: { name: 'initial' } }, registry = createMessageRegistry([family], defaults);
    defaults.label.name = 'mutated';
    expect(registry.defaultParams['label']?.['name']).toBe('initial');
    for (const value of [registry, registry.keys, registry.catalogs, registry.catalogs.en, registry.catalogs.tr, registry.defaultParams, registry.defaultParams['label']]) expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(MESSAGE_REGISTRY.catalogs.en)).toBe(true); expect(Object.isFrozen(LOCALES)).toBe(true);
  });
  it('preserves unknown keys without prototype lookup and unsupported locales fall back to English', () => {
    for (const key of ['not.a.key', '__proto__', 'constructor', 'toString']) { expect(t(key as MessageKey, {}, 'en')).toBe(key); expect(messageText(key, 'tr')).toBeUndefined(); }
    expect(t('cli.help', {}, 'de' as Locale)).toBe(t('cli.help', {}, 'en'));
    expect([messageText('cli.help', 'de' as Locale), messageText('cli.help', 'tr')]).toEqual([MESSAGE_REGISTRY.catalogs.en['cli.help'], MESSAGE_REGISTRY.catalogs.tr['cli.help']]);
    expect(t('cli.help', {}, 'tr')).not.toBe(t('cli.help', {}, 'en'));
  });
  it('preserves missing placeholders and substitutes literal values without regex replacement expansion', () => {
    for (const locale of ['en', 'tr'] as const) {
      for (const key of ['cli.run.cancel.notice', 'proposal.next.accepted'] as const) {
        const lines = t(key, { scope: 'team west', run: 'batch 7' }, locale).split('\n');
        expect.soft(lines.map(line => line.trim()), key).toContain("deckent run inspect --scope 'team west' --id 'batch 7'");
      }
      const values = { name: '$& {other}', version: 1, node: 'v26', platform: 'linux' };
      expect(messageText('cli.version', locale, values)).toBe(t('cli.version', values, locale));
      expect(messageText('cli.help', locale)).toContain('{name}');
      expect(messageText('cli.help', locale, {})).toContain('{name}');
      expect(messageText('error.node_version_low', locale, {})).toBe(t('error.node_version_low', {}, locale));
      expect(messageText('missing.{name}', locale, values)).toBeUndefined();
    }

    // A value can occur both in prose and in a command. Parse only the rendered argument slots, never run a suggested action.
    // These setup and recovery callers supply a shell word themselves. Still parse their rendered arguments below.
    const quotedScopes = new Set(['cli.policy.status.drift', 'setup.render.nothingApplied',
      'error.INSTALLATION_PUBLICATION_CHANGED.governedPolicy', 'error.PROJECT_ATTACHMENT_SOURCE_REGISTERED.relocate',
      'error.PROJECT_ATTACHMENT_SOURCE_REGISTERED.keep', 'error.PROJECT_ATTACHMENT_SOURCE_REGISTERED.new']);
    for (const locale of LOCALES) {
      const commands = MESSAGE_KEYS.filter(key => /\{sh_|(?:--[\w-]+|allow-target) \{\w+\}/u.test(MESSAGE_REGISTRY.catalogs[locale][key]!));
      for (const id of ['a b', 'x;y', '$(id)', "it's", '`id`', '', 'd8.a/b:@=-', '%+,', '$&{scope}']) {
        const words: string[] = [];
        for (const key of commands) {
          const template = MESSAGE_REGISTRY.catalogs[locale][key]!;
          const values = Object.fromEntries(params(template).map(name => [name, id]));
          if (quotedScopes.has(key) && template.includes('--scope {scope}')) values['scope'] = shellCommand([id]);
          const rendered = t(key, values, locale);
          let offset = 0;
          const expected = template.replace(/\{(sh_)?(\w+)\}/gu, (token, shell, name, index) => {
            const argument = shell || (name !== 'typed' && /(?:--[\w-]+|allow-target) $/u.test(template.slice(0, index)));
            const value = argument ? shellCommand([id]) : id;
            if (argument) words.push(rendered.slice(index + offset, index + offset + value.length));
            offset += value.length - token.length;
            return value;
          });
          expect(rendered, key).toBe(expected);
        }
        expect(words.length).toBeGreaterThan(100);
        if (process.platform !== 'win32') {
          const command = t('cli.task.dismissed', { scope: id, run: id, task: id }, locale).split('deckent task integration-restore ').at(-1)!;
          const script = `set -- ${command}; printf '%s\\0' "$@"; set -- ${words.join(' ')}; printf '%s\\0' "$@"`;
          expect(execFileSync('sh', ['-c', script], { encoding: 'utf8', timeout: 5000 })).toBe(
            ['--scope', id, '--run', id, '--task', id, ''].join('\0') + (id + '\0').repeat(words.length));
        }
      }
    }
    expect(shellCommand(['d8.a/b:@=-', '%+,', "O'Neil", ''])).toBe("d8.a/b:@=- '%+,' 'O'\\''Neil' ''");
    expect(t('cli.help', {}, 'en')).toContain('{name}');
    expect(t('cli.help', { name: '$&{unknown}' }, 'en')).toContain('$&{unknown}');
    expect(t('cli.version', { name: 'x', version: 0, node: 'n', platform: 'p' }, 'en')).toContain('v0');
  });
  it('resolves explicit, both product envs, config, LC_ALL, LANG and normalized/fallback locales in order', () => {
    const all = { DECKENT_LANGUAGE: 'en', DECKENT_LANG: 'tr', LC_ALL: 'tr_TR.UTF-8', LANG: 'en_US' };
    expect(resolveLocale('tr', all, 'en')).toBe('tr');
    expect(resolveLocale(undefined, all, 'tr')).toBe('en');
    expect(resolveLocale(undefined, { ...all, DECKENT_LANGUAGE: '' }, 'en')).toBe('tr');
    expect(resolveLocale(undefined, { LC_ALL: 'tr', LANG: 'tr' }, 'en')).toBe('en');
    expect(resolveLocale(undefined, { LC_ALL: 'tr_TR.UTF-8', LANG: 'en' })).toBe('tr');
    expect(resolveLocale(undefined, { LANG: 'tr_TR.UTF-8' })).toBe('tr');
    expect(resolveLocale(undefined, { LANG: 'de_DE' })).toBe('en');
    expect(resolveLocale('xx', { DECKENT_LANG: 'tr' })).toBe('tr');
  });
  it('registers floor defaults from the package manifest without altering the source templates', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as { engines: { node: string } };
    const floors = manifest.engines.node.match(/(?<=>=\s*)\d+\.\d+\.\d+/g)!.join(' / ');
    expect(floors).toBe('24.22.3 / 26.13.1');
    expect(MESSAGE_REGISTRY.defaultParams).toEqual({ 'error.node_version_low': { floor: floors } });
    // The Desktop window's door holds the same desktop texts as the product registry, and only those.
    const desktopKeys = MESSAGE_KEYS.filter(key => key.startsWith('desktop.'));
    expect(DESKTOP_MESSAGE_REGISTRY.keys).toEqual(desktopKeys);
    for (const locale of LOCALES) for (const key of desktopKeys) expect(desktopMessageText(key, locale, { build: 'b' })).toBe(messageText(key, locale, { build: 'b' }));
    expect(desktopMessageText('error.node_version_low', 'en')).toBeUndefined();
  });
  it('contains no top-level await or Node imports in the renderer-facing translation unit', async () => {
    for (const name of [...(await readdir(new URL('internal/', unit))).map(name => `internal/${name}`), 'desktop/index.ts']) {
      if (!name.endsWith('.ts')) continue;
      const path = new URL(name, unit), text = await readFile(path, 'utf8');
      const source = ts.createSourceFile(fileURLToPath(path), text, ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node, depth = 0) {
        expect(!(ts.isAwaitExpression(node) && depth === 0)).toBe(true);
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) expect(node.moduleSpecifier.text.startsWith('node:')).toBe(false);
        ts.forEachChild(node, child => visit(child, depth + Number(ts.isFunctionLike(node))));
      }
      visit(source);
    }
  });
  it('renders every error.* template with sample parameters unaltered by the error redactor (a hint must stay readable)', () => {
    // A sensitive word followed by `=`/`:`/whitespace masks the next word: human error output passes redactSensitive, so a catalog text
    // must never trigger it with its own words. A secret's {name} is a real secret name (ending in KEY/TOKEN), so the text must never put
    // whitespace after it (SECRET-WRITE rule); other {name}s (MCP servers and tools) are ordinary names.
    const sample = (key: string, param: string) => param === 'name' && key.startsWith('error.SECRET_') ? 'OPENAI_API_KEY' : param === 'action' ? 'set' : `sample-${param}`;
    const altered: string[] = [];
    for (const key of MESSAGE_KEYS.filter(key => key.startsWith('error.'))) {
      for (const locale of LOCALES) {
        const text = t(key, Object.fromEntries(params(MESSAGE_REGISTRY.catalogs[locale][key]!).map(param => [param, sample(key, param)])), locale);
        if (redactSensitive(text) !== text) altered.push(`${locale}:${key}`);
      }
    }
    expect(altered).toEqual([]);
  });
});
