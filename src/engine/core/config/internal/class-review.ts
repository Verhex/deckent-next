import { CORE_WORK_CLASSES, executionRegistrySchema, resolveTaskWorkClass, workClassRegistrySchema, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, sha256, type DeckentConfig } from '#platform/index.js';
import type { ConfigLayer } from './contract.js';

type Side = Readonly<{ effective: DeckentConfig; /** The written layer's own document. */ document: Record<string, unknown> }>;
/** A write that moves task kinds to another work class: what the person's card says, all from one read, and the digest their yes is bound to. */
export type WorkClassReview = Readonly<{ digest: string; changes: readonly Readonly<{ kind: string; classId: string | null; previousClassId: string | null;
    /** Hidden by this project's own list: it reaches the projects that inherit the written global layer. */ inherited?: true }>[];
  classes: WorkClassRegistry | undefined; settings: Readonly<Pick<NonNullable<NonNullable<DeckentConfig['execution']>['adoption']>, 'workPermit'> & Pick<DeckentConfig['approvals'], 'startPermit'>> }>;
const registryOf = (value: unknown) => (value as { admission?: { registry?: unknown } } | undefined)?.admission?.registry;
const rawClasses = (value: unknown) => (registryOf(value) as { workClasses?: unknown } | undefined)?.workClasses;
const classesOf = (value: unknown) => workClassRegistrySchema.safeParse(rawClasses(value)).data;
type Rows = readonly Readonly<{ kind: string; classId: string }>[];
const same = (before: unknown, after: unknown) => JSON.stringify(rawClasses(before) ?? null) === JSON.stringify(rawClasses(after) ?? null);
/** A partial layer holds no whole list, so its own rows count there. */
const rowsOf = (value: unknown): Rows => { const list = classesOf(value); if (list) return resolveTaskWorkClass('', undefined, list).policy.bindings;
  const rows = (rawClasses(value) as { bindings?: unknown } | undefined)?.bindings; return Array.isArray(rows) ? (rows as Rows).filter(row => !!row?.kind) : CORE_WORK_CLASSES.bindings; };
/** An earlier list that no longer resolves gives no kind a class; it must not block its own repair. */
const earlierRows = (value: unknown): Rows => { try { return rowsOf(value); } catch { return []; } };
/** The kinds whose class differs. A class decides what standing permits reach, so only a changed kind → class pair needs the card; a write that leaves the list alone is never read. */
function moved(before: unknown, after: unknown) {
  if (same(before, after)) return [];
  const [was, will] = [earlierRows(before), rowsOf(after)], classOf = (rows: Rows, kind: string) => rows.find(row => row.kind === kind)?.classId ?? null;
  return [...new Set([...was, ...will].map(row => row.kind))].sort()
    .map(kind => ({ kind, classId: classOf(will, kind), previousClassId: classOf(was, kind) })).filter(row => row.classId !== row.previousClassId);
}
export function workClassReview(layer: ConfigLayer, before: Side, after: Side): WorkClassReview | null {
  const registry = (side: Side) => executionRegistrySchema.safeParse(registryOf(side.effective)).data ?? null, effective = moved(before.effective, after.effective);
  const inherited = layer === 'global' ? moved(before.document, after.document).filter(row => !effective.some(own => own.kind === row.kind)).map(row => ({ ...row, inherited: true as const })) : [];
  const changes = [...effective, ...inherited];
  if (!changes.length) return null;
  const settings = { workPermit: before.effective.execution?.adoption?.workPermit, startPermit: before.effective.approvals.startPermit };
  return { changes, classes: classesOf(effective.length ? after.effective : after.document), settings,
    digest: sha256(JSON.stringify([changes, registry(before), registry(after), settings.workPermit ?? null, settings.startPermit ?? null])) };
}
/** Every write path ends here, under the layer lock too: a moved kind without the person's yes to exactly this review is refused, and so is a yes whose change is no longer there. */
export function assertWorkClassReviewed(review: WorkClassReview | null, acknowledged: string | undefined): void {
  if (acknowledged === undefined) { if (review) throw ErrorRegistry.createError('CODING_TEMPLATE_WORK_CLASS_REVIEW'); return; }
  if (acknowledged !== review?.digest) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD', { params: { reason: 'work-class-review-changed' } });
}
