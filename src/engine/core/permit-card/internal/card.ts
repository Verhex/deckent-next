import { NATIVE_CLI_WORKER_ADAPTER_ID, nativeCliWorkerWrapperSchema, type ExecutionProfileDefinition, type RunWorkPermit, type TaskGraph } from '#domain/index.js';
import { redactForRecord, t, terminalSafeText, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { sensitivePlaces } from './sensitive-paths.js';
import limits from './card-limits.json' with { type: 'json' };

export type PermitCard = Readonly<{ graph: Pick<TaskGraph, 'tasks'>; runId: string; permit: RunWorkPermit }>;
const shown = (raw: string, max: number, known?: KnownSecretSnapshot): string => {
  const clean = redactForRecord(terminalSafeText(redactForRecord(raw, known)), known).replace(/\s+/gu, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
};
const targetName = (permit: Pick<RunWorkPermit, 'target'>) => permit.target.id.replace(/^refs\/heads\//u, '');
/** Whether the plan card names the target whole. If not, there is no permit. */
export const permitTargetFitsCard = (permit: Pick<RunWorkPermit, 'target'>, known?: KnownSecretSnapshot): boolean => shown(targetName(permit), limits.targetChars, known) === targetName(permit) && !/[\p{Cc}\p{Cf}]/u.test(targetName(permit));
/** Whether a card names this path whole: uncut, unredacted and without an invisible character. */
export const pathFitsCard = (path: string, known?: KnownSecretSnapshot): boolean => shown(path, limits.pathChars, known) === path && !/[\p{Cc}\p{Cf}]/u.test(path);
export const cardPathLimits = Object.freeze({ paths: limits.paths, pathChars: limits.pathChars });
const permitPaths = ({ graph, permit }: PermitCard) => [...new Set(graph.tasks.filter(task => permit.tasks.includes(task.id)).flatMap(task => task.workInput?.scope.paths ?? []))].sort();

/** The sealed package list a worker profile carries (one or none); the plan card names it. */
export function sealedPackages(profile: Pick<ExecutionProfileDefinition, 'adapter' | 'parameters'>) {
  const parsed = profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data : undefined;
  return parsed?.schemaVersion === 2 && parsed.dependencies.state === 'sealed' ? [parsed.dependencies] : [];
}
/** Owner 373: whether the plan card states this permit whole: every covered path, uncut, in both languages, in the room it always has (less beside sealed
 * packages). If not, there is no permit. */
export function permitFitsCard(card: PermitCard, packages: boolean, known?: KnownSecretSnapshot): boolean {
  const paths = permitPaths(card), room = packages ? limits.packageCardChars : limits.cardChars;
  return paths.length <= limits.paths && paths.every(path => pathFitsCard(path, known))
    && (['en', 'tr'] as const).every(locale => permitLines(card, packages, locale, known).join('\n').length < room);
}
/** Why the card shows no permit although the setting is on. */
export const permitOmittedLine = (reason: 'paths' | 'target', locale: Locale) => reason === 'target' ? t('approval.plan.permit.omitted.target', { count: limits.targetChars }, locale) : t('approval.plan.permit.omitted', { count: limits.paths }, locale);
/** What the same yes lets deckent deliver, from the sealed permit and graph; in every render, never dropped to make room. `brief` = one line beside a package list. */
export function permitLines(card: PermitCard, brief: boolean, locale: Locale, known?: KnownSecretSnapshot): readonly string[] {
  const { permit, graph, runId } = card;
  const params = { classes: permit.workClasses.join(', '), covered: permit.tasks.length, total: graph.tasks.length, target: shown(targetName(permit), limits.targetChars, known),
    files: permit.maxFiles, lines: permit.maxLines, size: new Intl.NumberFormat(locale).format(permit.maxBytes), paths: permitPaths(card).join(', '),
    until: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(permit.expiresAt), reattempts: permit.reattempts, run: terminalSafeText(runId) };
  const added = permit.addedPlaces ? [t('approval.plan.permit.added', { count: permit.addedPlaces }, locale)] : [];
  return brief ? [t('approval.plan.permit.brief', params, locale), ...added] : [t('approval.plan.permit', params, locale), t('approval.plan.permit.paths', params, locale),
    t('approval.plan.permit.sensitive', { places: sensitivePlaces(locale) }, locale), ...added, t('approval.plan.permit.money', {}, locale), t('approval.plan.permit.until', params, locale)];
}
