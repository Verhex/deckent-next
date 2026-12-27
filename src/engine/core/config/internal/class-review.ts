import { CORE_WORK_CLASSES, executionRegistrySchema, resolveTaskWorkClass, workClassRegistrySchema, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, sha256, type DeckentConfig } from '#platform/index.js';
import type { ConfigLayer } from './contract.js';

type Side = Readonly<{ effective: DeckentConfig; /** The written layer's own document. */ document: Record<string, unknown> }>;
/** A write that moves task kinds to another work class: what the person's card says, all from one read, and the digest their yes is bound to. */
export type WorkClassReview = Readonly<{ digest: string; changes: readonly Readonly<{ kind: string; classId: string | null; previousClassId: string | null }>[];
  classes: WorkClassRegistry | undefined; settings: Readonly<Pick<NonNullable<NonNullable<DeckentConfig['execution']>['adoption']>, 'workPermit'> & Pick<DeckentConfig['approvals'], 'startPermit'>> }>;
const registryOf = (value: unknown) => (value as { admission?: { registry?: unknown } } | undefined)?.admission?.registry;
const classesOf = (value: unknown) => workClassRegistrySchema.safeParse((registryOf(value) as { workClasses?: unknown } | undefined)?.workClasses).data;
/** The kinds whose class differs. A class decides what standing permits reach, so only a changed kind → class pair needs the card. */
function moved(before: WorkClassRegistry | undefined, after: WorkClassRegistry | undefined, kinds: readonly string[]) {
  const classOf = (kind: string, registry: WorkClassRegistry | undefined) => resolveTaskWorkClass(kind, undefined, registry).workClass?.id ?? null;
  return [...new Set([...kinds, ...[CORE_WORK_CLASSES, before, after].flatMap(registry => registry?.bindings.map(row => row.kind) ?? [])])].sort()
    .map(kind => ({ kind, classId: classOf(kind, after), previousClassId: classOf(kind, before) })).filter(row => row.classId !== row.previousClassId);
}
export function workClassReview(layer: ConfigLayer, before: Side, after: Side): WorkClassReview | null {
  const registry = (side: Side) => executionRegistrySchema.safeParse(registryOf(side.effective)).data, [was, will] = [registry(before), registry(after)];
  const kinds = [was, will].flatMap(row => row?.kinds.map(entry => entry.kind) ?? []);
  const effective = moved(classesOf(before.effective), classesOf(after.effective), kinds);
  // A global change this project hides still moves the kinds of the other projects.
  const changes = effective.length || layer !== 'global' ? effective : moved(classesOf(before.document), classesOf(after.document), kinds);
  if (!changes.length) return null;
  const settings = { workPermit: before.effective.execution?.adoption?.workPermit, startPermit: before.effective.approvals.startPermit };
  return { changes, classes: classesOf(effective.length ? after.effective : after.document), settings,
    digest: sha256(JSON.stringify([changes, was ?? null, will ?? null, settings.workPermit ?? null, settings.startPermit ?? null])) };
}
/** Every write path ends here, under the layer lock too: a moved kind without the person's yes to exactly this review is refused. */
export function assertWorkClassReviewed(review: WorkClassReview | null, acknowledged: string | undefined): void {
  if (!review) return;
  if (acknowledged === undefined) throw ErrorRegistry.createError('CODING_TEMPLATE_WORK_CLASS_REVIEW');
  if (acknowledged !== review.digest) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD', { params: { reason: 'work-class-review-changed' } });
}
