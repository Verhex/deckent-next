import { t, type Locale } from '#platform/index.js';
import registry from './human.json' with { type: 'json' };

const text = (value: unknown): value is string => typeof value === 'string';
const whole = (value: unknown): value is number => typeof value === 'number';
const flag = (value: unknown): value is boolean => typeof value === 'boolean';
const list = <T>(item: (value: unknown) => value is T) => (value: unknown): value is T[] => Array.isArray(value) && value.length > 0 && value.every(item);

/**
 * The verification proposal in plain words, read from the exact text the person approves (it stays whole under Details; the answer binds that text).
 * A field is either said here or named with its value: every leaf these rows do not use is listed, so no wider right hides in the details.
 */
export function verificationSummary(proposal: string, locale: Locale): readonly string[] {
  // Keyed by the exact path, so a stored key with a dot cannot stand in for another field.
  const left = new Map<string, readonly [path: readonly string[], value: unknown]>();
  const read = (value: unknown, path: readonly string[]): void => {
    const entries = value !== null && typeof value === 'object' && (!Array.isArray(value) || value.some(item => item !== null && typeof item === 'object')) ? Object.entries(value) : [];
    if (entries.length) for (const [key, item] of entries) read(item, [...path, key]); else left.set(JSON.stringify(path), [path, value]);
  };
  read(JSON.parse(proposal), []);
  const peek = <T>(is: (value: unknown) => value is T, ...path: string[]) => { const value = left.get(JSON.stringify(path))?.[1]; return is(value) ? value : undefined; };
  const take = <T>(is: (value: unknown) => value is T, ...path: string[]) => { const value = peek(is, ...path); if (value !== undefined) left.delete(JSON.stringify(path)); return value; };
  /** One row, whatever was stored: controls are written out, and a long text says how long it is. */
  const said = (value: unknown) => {
    const line = text(value) ? /[\p{C}\p{Zl}\p{Zp}]/u.test(value) ? JSON.stringify(value) : value : JSON.stringify(value), max = registry.verificationSummary.textMax;
    return line.length <= max ? line : t('coding.verification.fact.cut', { text: [...line].slice(0, max).join(''), length: line.length }, locale);
  };
  const or = (value: unknown) => value === undefined ? '-' : said(value);

  take(whole, 'verificationInput', 'schemaVersion'); // the form of the record, not a right
  const workClass = take(text, 'verificationInput', 'workClass');
  const where = t('coding.verification.fact.where', { scope: or(take(text, 'scopeId')), kind: or(take(text, 'verification', 'kind')),
    profile: or(take(text, 'profile', 'id')), version: or(take(whole, 'profile', 'version')) }, locale);
  const paths = take(list(text), 'verificationInput', 'scope', 'paths'), change = take(flag, 'verificationInput', 'noChangeAllowed');
  const passes: string[] = [];
  for (let at = 0; [...left.values()].some(([path]) => path[0] === 'verification' && path[1] === 'criteria' && path[2] === String(at)); at++) {
    const row = ['verification', 'criteria', String(at)], codes = peek(list(whole), ...row, 'parameters', 'acceptedExitCodes');
    if (codes === undefined || peek(text, ...row, 'evaluator', 'id') !== 'process-exit' || peek(whole, ...row, 'evaluator', 'version') !== 1) continue;
    take(text, ...row, 'evaluator', 'id'); take(whole, ...row, 'evaluator', 'version'); take(list(whole), ...row, 'parameters', 'acceptedExitCodes');
    passes.push(t('coding.verification.fact.exit', { codes: codes.join(', ') }, locale));
  }
  const required = take(flag, 'verification', 'required');
  const rows = [
    workClass === undefined ? where : `${where} · ${t('coding.verification.fact.workClass', { workClass: said(workClass) }, locale)}`,
    t('coding.verification.fact.task', { task: or(take(text, 'verificationInput', 'task')) }, locale),
    t('coding.verification.fact.acceptance', { acceptance: or(take(text, 'verificationInput', 'acceptance')) }, locale),
    t('coding.verification.fact.files', { files: paths?.includes('**') ? t('coding.verification.fact.allFiles', {}, locale) : or(paths?.join(', ')),
      change: change ? t('coding.verification.fact.noChange', {}, locale) : t('coding.verification.fact.mustChange', {}, locale) }, locale),
    t('coding.verification.fact.pass', { criteria: passes.join('; ') || '-', required: required === undefined ? '-'
      : required ? t('coding.verification.fact.required', {}, locale) : t('coding.verification.fact.optional', {}, locale) }, locale),
  ];
  return left.size === 0 ? rows : [...rows, t('coding.verification.fact.other', { fields: [...left.values()].map(([path, value]) => `${said(path.join('.'))} = ${said(JSON.stringify(value))}`).join('; ') }, locale)];
}
