import { messageText, t, type Locale, type MessageKey, type Params } from '#platform/core/i18n/index.js';
import type { ErrorCategory } from './error.js';
import { mergeErrorDefinitions } from './merge.js';
export interface ErrorEntry { readonly message: string; readonly suggestion?: string; readonly whatHappened?: string; readonly why?: string; readonly howToFix?: readonly string[] }
/** KG3 F3: the authorization-refusal class a code belongs to. One class per code; a caller names the classes it counts (`isAuthorizationRefusal`). */
export type AuthorizationRefusal = 'policy-denied' | 'approval-unsupported' | 'scope-unknown' | 'approval-denied' | 'policy-unavailable' | 'authentication' | 'delivery';
/** Owner B2-1 (2026-11-09): the one authorization-refusal class every person-facing surface counts; engine recovery and reconciliation keep their own lists. */
export const PERSON_AUTHORIZATION_REFUSALS: readonly AuthorizationRefusal[] = Object.freeze(['policy-denied', 'approval-unsupported', 'scope-unknown', 'approval-denied', 'delivery']);
/** One registered error code: its exit category, the localized renderer, its refusal class and its launch disposition (`permanent` closes the
 * Attempt as `launch-refused`, `held` parks the Run; absent = transient). */
export interface ErrorDefinition { readonly category: ErrorCategory; readonly render: (params: Params, locale: Locale) => ErrorEntry;
  readonly refusal?: AuthorizationRefusal; readonly launch?: 'permanent' | 'held';
  /** K09 R8: the catalog clause (filled into the `{repeat}` placeholder) whose next step repeats the work: rerun the request, start a new Run. */
  readonly repeat?: (params: Params) => MessageKey;
  /** K09 R12: the catalog sentence (`<key>.held`) stating only the fact of a code whose ordinary text gives the person a preparation step; it
   * replaces the whole text while the Run's worker exit is unsettled. Unlike `repeat` it does not mark the code as repeating the work. */
  readonly held?: () => MessageKey }
export type ErrorDefinitions = Readonly<Record<string, ErrorDefinition>>;
/** The codes a catalog family names `<prefix><CODE>`; a code with no catalog sentence does not type-check. */
type PlainCode<P extends string> = MessageKey extends infer K ? K extends `${P}${infer C}` ? C : never : never;
/** KG14 F-H2c: codes whose only text is their catalog sentence `<prefix><CODE>` with the caller's params (`scripts/architecture-check.mjs` checks each key). */
export const plainErrors = <P extends string>(prefix: P, codes: { readonly [C in PlainCode<P>]?: ErrorCategory }): ErrorDefinitions =>
  Object.freeze(Object.fromEntries(Object.entries(codes as Readonly<Record<string, ErrorCategory>>).map(([code, category]) => {
    const key = `${prefix}${code}` as MessageKey, repeat = `${key}.repeat` as MessageKey, held = `${key}.held` as MessageKey;
    return [code, { category, render: (p: Params, l: Locale) => ({ message: t(key, p, l) }), ...(messageText(repeat, 'en') !== undefined && { repeat: () => repeat }),
      ...(messageText(held, 'en') !== undefined && { held: () => held }) }];
  })));
/** K09 R8: the one place a repeat-work next step is decided. A Run with unreconciled worker exit evidence (`exitReconciliation` 'pending',
 * set by the caller from `needsExitReconciliation`) or an unchecked one ('unknown') drops the clause and names the reconcile or inspect step
 * instead; a code with a `held` sentence shows only that fact (K09 R12); any other failure keeps its sentence byte for byte. */
export function renderError(definition: ErrorDefinition, params: Params, locale: Locale): ErrorEntry {
  const held = params['exitReconciliation'], unsettled = held === 'pending' || held === 'unknown';
  const key = definition.repeat?.(params) ?? (unsettled ? definition.held?.() : undefined);
  if (key === undefined) return definition.render(params, locale);
  // K09 R12: the fact alone, no step of its own (the caller shows the one step: the service's, or the reconcile or inspect step).
  if (!definition.repeat) return { message: t(key, params, locale) };
  if (!unsettled) return definition.render({ ...params, repeat: t(key, params, locale) }, locale);
  const entry = definition.render({ ...params, repeat: '' }, locale), step = exitStepText(params, locale);
  return entry.suggestion === undefined ? { ...entry, message: `${entry.message} ${step}` } : { ...entry, suggestion: `${entry.suggestion} ${step}` };
}
/** K09 R10: the step that replaces repeat-work advice for a Run whose worker exit is unsettled (`exitReconciliation`); none otherwise. */
export function exitStepText(params: Params, locale: Locale): string | undefined {
  const held = params['exitReconciliation'];
  return held === 'pending' ? t('run.exitEvidence.journalReconcile', {}, locale) : held === 'unknown'
    ? t('run.exitEvidence.inspectFirst', { command: ['deckent', 'run', 'inspect', '--scope', String(params['exitScope']), '--id', String(params['exitRun'])].map(shellWord).join(' ') }, locale)
    : undefined;
}
export const quotedShellWord = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const shellWord = (value: string) => /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : quotedShellWord(value);
/** One table from its parts in source order; a code defined in two parts fails closed (ERROR_REGISTRY_DUPLICATE), as across fragments. */
export const errorTable = (source: string, ...parts: readonly ErrorDefinitions[]): ErrorDefinitions => mergeErrorDefinitions(parts.map(part => [source, part]));
