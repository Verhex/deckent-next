import { CORE_WORK_CLASSES, executionRegistrySchema, resolveTaskWorkClass, workClassRegistrySchema, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, sha256, type DeckentConfig } from '#platform/index.js';
import type { ConfigLayer } from './contract.js';

type Side = Readonly<{ effective: DeckentConfig; /** The written layer's own document. */ document: Record<string, unknown> }>;
/** A write that moves task kinds to another work class: what the person's card says, all from one read, and the digest their yes is bound to. */
export type WorkClassReview = Readonly<{ digest: string; layer: ConfigLayer; changes: readonly Readonly<{ kind: string; classId: string | null; previousClassId: string | null;
    /** Hidden by this project's own list: it reaches the projects that inherit the written global layer. */ inherited?: true }>[];
  classes: WorkClassRegistry | undefined; settings: Readonly<Pick<NonNullable<NonNullable<DeckentConfig['execution']>['adoption']>, 'workPermit'> & Pick<DeckentConfig['approvals'], 'startPermit'>> }>;
const registryOf = (value: unknown) => (value as { admission?: { registry?: unknown } } | undefined)?.admission?.registry;
const rawClasses = (value: unknown) => (registryOf(value) as { workClasses?: unknown } | undefined)?.workClasses;
const classesOf = (value: unknown) => workClassRegistrySchema.safeParse(rawClasses(value)).data;
type Rows = readonly Readonly<{ kind: string; classId: string }>[];
const same = (before: unknown, after: unknown) => JSON.stringify(rawClasses(before) ?? null) === JSON.stringify(rawClasses(after) ?? null);
const boundRows = (value: unknown): Rows => resolveTaskWorkClass('', undefined, classesOf(value)).policy.bindings;
/** An earlier list that no longer resolves gives no kind a class; it must not block its own repair. */
const earlierRows = (value: unknown): Rows => { try { return boundRows(value); } catch { return []; } };
/** The global layer's own rows over Core's, never resolved: a project may define the classes they name, and the check of the merged configuration decides whether the write is valid. */
function layerRows(value: unknown): Rows {
  const list = rawClasses(value) as { schemaVersion?: unknown; bindings?: unknown } | undefined, own = Array.isArray(list?.bindings) ? (list.bindings as Rows).filter(row => !!row?.kind) : [];
  return [...new Map([...(list?.schemaVersion === 1 ? [] : CORE_WORK_CLASSES.bindings), ...own].map(row => [row.kind, row])).values()];
}
/** The kinds whose class differs. A class decides what standing permits reach, so only a changed kind → class pair needs the card. */
function moved(was: Rows, will: Rows) {
  const classOf = (rows: Rows, kind: string) => rows.find(row => row.kind === kind)?.classId ?? null;
  return [...new Set([...was, ...will].map(row => row.kind))].sort()
    .map(kind => ({ kind, classId: classOf(will, kind), previousClassId: classOf(was, kind) })).filter(row => row.classId !== row.previousClassId);
}
export function workClassReview(layer: ConfigLayer, before: Side, after: Side): WorkClassReview | null {
  const registry = (side: Side) => executionRegistrySchema.safeParse(registryOf(side.effective)).data ?? null;
  // A write that leaves the list alone is never resolved, so an old broken list blocks no other key.
  const untouched = same(before.effective, after.effective), effective = untouched ? [] : moved(earlierRows(before.effective), boundRows(after.effective));
  const inherited = layer === 'global' ? moved(layerRows(before.document), layerRows(after.document)).filter(row => !effective.some(own => own.kind === row.kind)).map(row => ({ ...row, inherited: true as const })) : [];
  const changes = [...effective, ...inherited];
  if (!changes.length) return null;
  const settings = { workPermit: before.effective.execution?.adoption?.workPermit, startPermit: before.effective.approvals.startPermit };
  return { layer, changes, classes: untouched && !earlierRows(after.effective).length ? undefined : classesOf(after.effective), settings,
    digest: sha256(JSON.stringify([changes, registry(before), registry(after), settings.workPermit ?? null, settings.startPermit ?? null])) };
}
/** Every write path ends here, under the layer lock too: a moved kind without the person's yes to exactly this review is refused, and so is a yes whose change is no longer there. */
export function assertWorkClassReviewed(review: WorkClassReview | null, acknowledged: string | undefined): void {
  if (acknowledged === undefined) { if (review) throw ErrorRegistry.createError('CODING_TEMPLATE_WORK_CLASS_REVIEW'); return; }
  if (acknowledged !== review?.digest) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD', { params: { reason: 'work-class-review-changed' } });
}
