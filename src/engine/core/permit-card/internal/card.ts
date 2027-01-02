import { NATIVE_CLI_WORKER_ADAPTER_ID, nativeCliWorkerWrapperSchema, resolveTaskWorkClass, type ExecutionProfileDefinition, type RunProposalBinding, type RunWorkPermit, type TaskGraph, type WorkerAssignment, type WorkClassRegistry } from '#domain/index.js';
import { redactForRecord, shellCommand, t, terminalSafeText, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { sensitivePlaces } from './sensitive-paths.js';
import limits from './card-limits.json' with { type: 'json' };

export type PermitCard = Readonly<{ graph: Pick<TaskGraph, 'tasks'>; runId: string; permit: RunWorkPermit }>;
export const shown = (raw: string, max: number, known?: KnownSecretSnapshot): string => {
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

/** ATAMA-1: the worker the system chose for a task (sealed in the admission input the person approves) and the listed ones it skipped; F2-12: how it was chosen goes under details. */
export function assignmentRows(assignment: WorkerAssignment, locale: Locale, bounds: { assignmentChars: number; workClassChars: number }, known?: KnownSecretSnapshot): { head: string[]; detail: string[] } {
  const worker = t('assignment.card.worker', { modelId: shown(assignment.modelId, bounds.assignmentChars, known), channelId: shown(assignment.channelId, bounds.assignmentChars, known) }, locale);
  const sel = 'selector' in assignment ? assignment.selector : undefined, choice = { effort: assignment.effort.level ?? t('assignment.effort.cliDefault', {}, locale), workClass: shown(assignment.workClass, bounds.workClassChars, known), position: assignment.candidateIndex + 1 };
  const how = !sel && assignment.skipped.length === assignment.candidateIndex ? t('assignment.card.workerChoiceFirst', choice, locale) : t('assignment.card.workerChoice', choice, locale); // A5 #12: plain words
  const detail = [how];
  if (sel) {
    detail.push(t('assignment.card.selector', { position: sel.position + 1, expanded: sel.expanded, revision: shown(sel.roleRevision, bounds.workClassChars, known) }, locale));
    const skipped = assignment.skipped.find(row => row.index === assignment.candidateIndex);
    if (skipped) {
      const model = shown(skipped.modelId, bounds.assignmentChars, known);
      if ('minCliVersion' in skipped && typeof skipped.minCliVersion === 'string') detail.push(t('assignment.card.cli', { model, minimum: skipped.minCliVersion }, locale));
      else if (skipped.reason === 'WORKER_MODEL_NOT_ACTIVE') detail.push(t('assignment.card.inactive', { model }, locale));
      else if (skipped.reason === 'WORKER_MODEL_ROLE_REFUSED') detail.push(t('assignment.card.role', { model }, locale));
      else if (skipped.reason === 'WORKER_MODEL_RETIRED' || skipped.reason === 'WORKER_MODEL_NOT_CURRENT') detail.push(t('assignment.card.lifecycle', { model }, locale));
      else detail.push(t('assignment.card.skipped', { model, reason: skipped.reason }, locale));
    }
  }
  return { head: [worker], detail };
}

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
/** Why parts of a job, or the whole job, stay with the person although the setting is on. `label`, `bound`: the class the plan names and the one the task kind is registered for. */
export type PermitPartGap = Readonly<{ taskId: string; kind: string; reason: 'kind' | 'class' | 'paths' | 'predecessor'; label?: string; bound?: string }>;
export type PermitGaps = Readonly<{ job: 'target' | 'metered' | null; parts: readonly PermitPartGap[]; /** The kinds `deckent coding template` can give a class. */ coding?: readonly string[] }>;
export type PermitKind = Readonly<{ kind: string; classId: string | null; state: 'covered' | 'outside' | 'unbound' }>;
/** `coding`: the kinds `deckent coding template` can give a class. */
export type PermitCoverage = Readonly<{ target: boolean; kinds: readonly PermitKind[]; coding: readonly string[] }>;
const name = (raw: string, known?: KnownSecretSnapshot) => shown(raw, limits.nameChars, known);
/** A known secret stays masked in a printed command too, where a plain name is never cut. */
const maskedName = (raw: string, known?: KnownSecretSnapshot) => redactForRecord(raw, known) === raw ? raw : name(raw, known);
/** Coverage for doctor and `config set`, text and JSON alike: a kind that matches a known secret is masked before any surface reads it. */
export const maskedCoverage = (coverage: PermitCoverage, known?: KnownSecretSnapshot): PermitCoverage => ({ ...coverage,
  kinds: coverage.kinds.map(row => ({ ...row, kind: maskedName(row.kind, known), classId: row.classId === null ? null : maskedName(row.classId, known) })), coding: coverage.coding.map(kind => maskedName(kind, known)) });
const list = (values: readonly string[], locale: Locale) => values.slice(0, limits.names).join(', ') + (values.length > limits.names ? ' ' + t('approval.plan.permit.gap.more', { count: values.length - limits.names }, locale) : '');
/** What would cover a class: the setting can add `feature`; no setting covers a higher one. */
const classStep = (classes: readonly (string | null | undefined)[], locale: Locale) => classes.every(id => id === 'small' || id === 'feature') ? t('approval.plan.permit.gap.classStep', {}, locale) : t('approval.plan.permit.gap.classAlways', {}, locale);
/** The class a plan names, with the one its task kind is registered for when they differ. */
export const classPair = (label: string, bound: string | undefined, locale: Locale) => bound === undefined || bound === label ? label : t('approval.plan.permit.gap.classPair', { label, bound }, locale);
/** What the permit leaves out, one line per reason, for the plan card. `brief` = one line in all, when the card has no room. */
export function permitGapLines(gaps: PermitGaps, graph: Pick<TaskGraph, 'tasks'>, brief: boolean, locale: Locale, known?: KnownSecretSnapshot): readonly string[] {
  if (gaps.job) return [gaps.job === 'target' ? t('approval.plan.permit.gap.target', {}, locale) : t('approval.plan.permit.gap.metered', {}, locale)];
  if (!gaps.parts.length) return [];
  if (brief) return [t('approval.plan.permit.gap.brief', { count: gaps.parts.length, total: graph.tasks.length }, locale)];
  const groups = new Map<string, PermitPartGap[]>();
  for (const gap of gaps.parts) { const key = JSON.stringify([gap.reason, gap.reason === 'kind' ? gap.kind : '', gap.label, gap.bound]); groups.set(key, [...groups.get(key) ?? [], gap]); }
  return [...groups.values()].map(rows => {
    const [first] = rows as [PermitPartGap], parts = list(rows.map(row => { const input = graph.tasks.find(task => task.id === row.taskId)?.workInput; return name(input?.title ?? input?.task ?? row.taskId, known); }), locale);
    switch (first.reason) {
      case 'kind': return `${t('approval.plan.permit.gap.kind', { parts, kind: name(first.kind, known) }, locale)} ${gaps.coding && !gaps.coding.includes(first.kind) ? t('approval.plan.permit.gap.kindOther', {}, locale) : t('approval.plan.permit.gap.kindStep', { kind: maskedName(first.kind, known) }, locale)}`;
      case 'class': return `${t('approval.plan.permit.gap.class', { parts, classes: classPair(name(first.label!, known), name(first.bound!, known), locale) }, locale)} ${classStep([first.label, first.bound], locale)}`;
      case 'paths': return t('approval.plan.permit.gap.paths', { parts }, locale);
      case 'predecessor': return t('approval.plan.permit.gap.predecessor', { parts }, locale);
    }
  });
}
/** Reads, for the card's words only, why the installation as it is now leaves parts of a job out; never sealed. */
export type PermitGapReader = (graph: TaskGraph, proposal: RunProposalBinding) => PermitGaps | null;
/** The plan card's note on those parts: the sealed permit says which are out, the reader only why. It gives way to the card's own content: one line, then none. */
export function permitGapNote(gaps: PermitGaps | null | undefined, graph: Pick<TaskGraph, 'tasks'>, permit: RunWorkPermit | undefined, locale: Locale, known?: KnownSecretSnapshot) {
  const left = gaps && permit ? { ...gaps, job: null, parts: gaps.parts.filter(row => !permit.tasks.includes(row.taskId)) } : gaps, length = (rows: readonly string[]) => rows.join('\n').length;
  let lines = left ? permitGapLines(left, graph, false, locale, known) : [];
  return { lines: () => lines,
    shorten() { const brief = left ? permitGapLines(left, graph, true, locale, known) : []; if (length(brief) >= length(lines)) return false; lines = brief; return true; },
    drop() { if (!lines.length) return false; lines = []; return true; } };
}
/** A task's class on the plan card. The plan's own label, often an AI's, never hides the class the installation registered for the task kind. */
export function taskClassText(task: TaskGraph['tasks'][number], sealed: string | undefined, unknown: string, registry: WorkClassRegistry | undefined, locale: Locale, known?: KnownSecretSnapshot): string {
  const label = sealed ?? task.workClass ?? task.workInput?.workClass, bound = resolveTaskWorkClass(task.kind, undefined, registry).workClass?.id, text = (raw: string) => shown(raw, limits.classChars, known);
  return label === undefined ? unknown : classPair(text(label), bound === undefined ? undefined : text(bound), locale);
}
/** Which task kinds the turned-on permit reaches and which keep asking, each with its next step: doctor and the config change that turns it on. */
export function permitCoverageRows({ target, kinds, coding }: PermitCoverage, locale: Locale): readonly Readonly<{ id: 'target' | 'covered' | 'outside' | 'unbound'; text: string; next?: string }>[] {
  const of = (state: PermitKind['state']) => kinds.filter(row => row.state === state), covered = of('covered'), outside = of('outside'), unbound = of('unbound'), settable = unbound.find(row => coding.includes(row.kind));
  const named = (rows: readonly PermitKind[]) => list(rows.map(row => row.classId === null ? name(row.kind) : `${name(row.kind)} (${name(row.classId)})`), locale);
  return [...(target ? [] : [{ id: 'target' as const, text: t('permit.coverage.target', {}, locale), next: 'deckent config get execution.adoption' }]),
    ...(covered.length ? [{ id: 'covered' as const, text: t('permit.coverage.covered', { kinds: named(covered) }, locale) }] : []),
    ...(outside.length ? [{ id: 'outside' as const, text: `${t('permit.coverage.outside', { kinds: named(outside) }, locale)} ${outside.some(row => row.classId === 'feature') ? t('approval.plan.permit.gap.classStep', {}, locale) : t('approval.plan.permit.gap.classAlways', {}, locale)}` }] : []),
    ...(unbound.length ? [{ id: 'unbound' as const, text: t('permit.coverage.unbound', { kinds: named(unbound) }, locale), ...(settable ? { next: shellCommand(['deckent', 'coding', 'template', '--kind', settable.kind, '--work-class', 'feature']) } : {}) }] : [])];
}
/** What the same yes lets deckent deliver, from the sealed permit and graph; in every render, never dropped to make room. `brief` = one line beside a package list. */
export function permitLines(card: PermitCard, brief: boolean, locale: Locale, known?: KnownSecretSnapshot): readonly string[] {
  const { permit, graph, runId } = card;
  const params = { classes: classPair(permit.workClasses.join(', '), permit.requiredClasses.filter(id => !permit.workClasses.includes(id)).join(', ') || undefined, locale), covered: permit.tasks.length, total: graph.tasks.length, target: shown(targetName(permit), limits.targetChars, known),
    files: permit.maxFiles, lines: permit.maxLines, size: new Intl.NumberFormat(locale).format(permit.maxBytes), paths: permitPaths(card).join(', '),
    until: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(permit.expiresAt), reattempts: permit.reattempts, run: terminalSafeText(runId) };
  const added = permit.addedPlaces ? [t('approval.plan.permit.added', { count: permit.addedPlaces }, locale)] : [];
  return brief ? [t('approval.plan.permit.brief', params, locale), ...added] : [t('approval.plan.permit', params, locale), t('approval.plan.permit.paths', params, locale),
    t('approval.plan.permit.sensitive', { places: sensitivePlaces(locale) }, locale), ...added, t('approval.plan.permit.money', {}, locale), t('approval.plan.permit.until', params, locale)];
}
