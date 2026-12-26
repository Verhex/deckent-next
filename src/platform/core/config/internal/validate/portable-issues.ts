import { z } from 'zod';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { t, type Locale } from '#platform/core/i18n/index.js';
import { CORE_SCHEMA, configSections } from '../schema.js';
import type { ConfigIssue } from './issues.js';
/** The schema a value meets below its default, optional and pipe wrappers. */
export function unwrapSchema(candidate: unknown): unknown {
  const seen = new Set<unknown>();
  while (!seen.has(candidate)) {
    seen.add(candidate);
    if (candidate instanceof z.ZodDefault || candidate instanceof z.ZodPrefault || candidate instanceof z.ZodOptional || candidate instanceof z.ZodNullable || candidate instanceof z.ZodReadonly) candidate = candidate.unwrap();
    else if (candidate instanceof z.ZodPipe) candidate = candidate.in;
    else break;
  }
  return candidate;
}
const SCHEMA_REASONS = new Set(['invalid_type', 'invalid_literal', 'invalid_enum_value', 'invalid_string', 'invalid_union', 'invalid_union_discriminator', 'invalid_key', 'invalid_element', 'unrecognized_keys', 'not_multiple_of', 'too_small', 'too_big', 'custom']);
/** The nodes below `part` and the name it may leave this process under; none when no schema declares it. A record's key is the person's own data. */
function below(schemas: readonly unknown[], part: string): { name: string; nodes: unknown[] } | undefined {
  const members = (schema: unknown): unknown[] => { const node = unwrapSchema(schema); return node instanceof z.ZodUnion ? node.options.flatMap(members) : [node]; };
  const nodes = schemas.flatMap(members);
  const declared = nodes.flatMap(node => node instanceof z.ZodObject && Object.hasOwn(node.shape, part) ? [node.shape[part]] : []);
  if (declared.length) return { name: part, nodes: declared };
  // A list position reads the same as a record key: an unknown key with dots in it could end in the person's own number.
  const entries = nodes.flatMap(node => node instanceof z.ZodRecord ? [node.valueType] : node instanceof z.ZodArray && /^\d+$/u.test(part) ? [node.element] : []);
  return entries.length ? { name: '*', nodes: entries } : undefined;
}
function portableField(path: string): string {
  if (path === '$') return path;
  const [head = '', ...rest] = path.split('.'), section = Object.hasOwn(CORE_SCHEMA.shape, head) ? CORE_SCHEMA.shape[head as keyof typeof CORE_SCHEMA.shape] : configSections().get(head)?.schema;
  if (!section) return '*';
  const names = [head]; let nodes: unknown[] = [section];
  for (const part of rest) {
    const found = below(nodes, part);
    if (!found) { names.push('*'); break; }
    names.push(found.name); nodes = found.nodes;
  }
  return names.join('.');
}
/** The issues as they may leave this process (service answer, JSON record, MCP): setting names a schema declares and defined reasons. A file, a value, an unknown key and a
 * person's own record key are never in them; the terminal's own text, which names the file, stays in the error's `localize`. */
export function portableConfigIssues(issues: readonly ConfigIssue[], locale: Locale): string {
  return [...new Set(issues.map(({ path, reason }) => {
    const code = SCHEMA_REASONS.has(reason) || /^[A-Z][A-Z0-9_]{2,63}$/u.test(reason) ? reason : 'SECTION_INVALID', text = ErrorRegistry.get(code, locale)?.message;
    return t('config.valueInvalid', { path: portableField(path), reason: text && !/\{\w+\}/u.test(text) ? `${code}: ${text}` : code === 'unrecognized_keys' ? t('config.issue.unrecognized', {}, locale)
      : code === 'invalid_type' ? t('config.issue.type', {}, locale) : code }, locale);
  }))].join('; ');
}
