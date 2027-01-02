import { resolveTaskWorkClass } from '#domain/index.js';
import { permitKinds, type WorkClassReview } from '#engine/index.js';
import { redactForRecord, t, terminalSafeText, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { CliCardOption } from '#surfaces/core/cli-human/index.js';

/** What a changed kind → class pair does, for the coding template and every config write: the pair, the classes to choose from, the standing permits, other work. */
export function classReviewLines(review: WorkClassReview, locale: Locale, known: KnownSecretSnapshot | undefined, kinds = true): string[] {
  const { workPermit, startPermit } = review.settings, none = t('clisetup.coding.class.noneWord', {}, locale), text = (raw: string) => terminalSafeText(redactForRecord(raw, known));
  return [...review.changes.flatMap(({ kind, classId, previousClassId, inherited }) => [...(kinds ? [t('clisetup.coding.result.kind', { kind: text(kind) }, locale)] : []),
    t('clisetup.coding.class.change', { previous: previousClassId === null ? none : text(previousClassId), workClass: classId === null ? none : text(classId) }, locale),
    ...(kind === 'independent-review' && classId === 'review' ? [t('agent.review.setup', {}, locale)] : []),
    ...(kind === 'independent-review' && previousClassId === 'review' && classId === null ? [t('agent.review.off', {}, locale)] : []),
    inherited ? t('config.classReview.inherited', {}, locale) : classId === null ? t('clisetup.coding.class.none', { kind: text(kind) }, locale) : !workPermit?.enabled ? t('clisetup.coding.class.permitOff', {}, locale)
      : permitKinds(workPermit, review.classes, [kind])[0]!.state === 'covered' ? t('clisetup.coding.class.covered', {}, locale) : t('clisetup.coding.class.outside', {}, locale)]),
  ...(review.layer === 'global' ? [t('config.classReview.global', {}, locale)] : []), t('clisetup.coding.class.registered', { classes: resolveTaskWorkClass(review.changes[0]!.kind, undefined, review.classes).policy.classes.map(row => text(row.id)).join(', ') }, locale),
  t('clisetup.coding.class.work', {}, locale), ...(startPermit?.enabled ? [t('clisetup.coding.class.start', {}, locale)] : [])];
}
/** The card's answers; a yes that replaces one class names both. */
export function classReviewOptions(review: WorkClassReview | undefined, locale: Locale, known?: KnownSecretSnapshot): CliCardOption[] {
  const [only] = review?.changes.length === 1 ? review.changes : [], text = (raw: string) => terminalSafeText(redactForRecord(raw, known));
  return [{ id: 'apply', label: only?.previousClassId && only.classId ? t('clisetup.coding.card.applyClass', { previous: text(only.previousClassId), workClass: text(only.classId) }, locale) : t('clisetup.coding.card.apply', {}, locale), role: 'yes' },
    { id: 'no', label: t('clisetup.coding.card.cancel', {}, locale), role: 'no' }];
}
