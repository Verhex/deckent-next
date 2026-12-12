import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { identitySchema } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';

/** v33 `followSurfaceEvents`: one long-lived, bounded, resumable subscription to the ledger publications of one scope. Events carry ids
 * only; details stay behind the existing authorized reads. Delivery and generic operation/effect events cover work that is not code. */
export const SURFACE_SUBSCRIPTION_KINDS = ['approval', 'run', 'worker', 'delivery', 'operation'] as const;
export type SurfaceSubscriptionKind = typeof SURFACE_SUBSCRIPTION_KINDS[number];
const kindSchema = z.enum(SURFACE_SUBSCRIPTION_KINDS);
/** Opaque to clients: this service instance's journal epoch, a position in it and a tag of the authorization binding it was issued under. */
const positionSchema = z.string().regex(/^[0-9a-f]{32}\.\d{1,15}\.[0-9a-f]{16}$/);
const idsSchema = z.array(identitySchema).readonly();
export const followSurfaceEventsInputSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, position: positionSchema.nullable() }).readonly();
export const surfaceSubscriptionEventSchema = z.discriminatedUnion('type', [
  /** `start`: no position given; `gap`: the position is unknown, expired, from another instance or another binding; `overflow`: this consumer fell behind. */
  z.strictObject({ type: z.literal('snapshot'), reason: z.enum(['start', 'gap', 'overflow']), position: positionSchema, truncated: z.boolean(),
    items: z.strictObject({ approval: idsSchema, run: idsSchema, worker: idsSchema, delivery: idsSchema, operation: idsSchema }) }),
  z.strictObject({ type: z.literal('resumed'), position: positionSchema }),
  /** Sent after a quiet heartbeat interval, once the subscriber was authorized again: a gone peer is noticed by the write, a revocation by the check. */
  z.strictObject({ type: z.literal('heartbeat'), position: positionSchema }),
  z.strictObject({ type: z.literal('change'), kind: kindSchema, id: identitySchema, position: positionSchema }),
]);
export type SurfaceSubscriptionEvent = z.infer<typeof surfaceSubscriptionEventSchema>;
export const followSurfaceEventsResultSchema = z.strictObject({ schemaVersion: z.literal(1), end: z.enum(['stopping', 'denied']), position: positionSchema.nullable() }).readonly();
export type FollowSurfaceEventsResult = z.infer<typeof followSurfaceEventsResultSchema>;
/** `missed`: earlier revisions of this row the ledger tail did not see (a skipped revision is never delivered as a seamless change). */
type Row = Readonly<{ kind: SurfaceSubscriptionKind; id: string; missed?: number }>;
type Entry = Readonly<{ kind: SurfaceSubscriptionKind; id: string; missed: number; seq: number }>;
const tag = (binding: string) => createHash('sha256').update(binding).digest('hex').slice(0, 16);

/** One scope's journal for this service instance: a bounded ring of publications in arrival order. Its epoch changes with every instance,
 * so a position never resumes across a restart; a position older than the ring is a gap, never a silent loss. */
export class SurfaceJournal {
  private readonly epoch = randomUUID().replaceAll('-', '');
  private readonly ring: Entry[] = [];
  private head = 0;
  private waiters: (() => void)[] = [];
  constructor(private readonly capacity: number) { if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('SURFACE_JOURNAL_CAPACITY'); }
  get latest(): number { return this.head; }
  append(rows: readonly Row[]): void {
    if (!rows.length) return;
    for (const row of rows) { this.ring.push({ kind: row.kind, id: row.id, missed: row.missed ?? 0, seq: ++this.head }); if (this.ring.length > this.capacity) this.ring.shift(); }
    const wake = this.waiters; this.waiters = []; for (const resume of wake) resume();
  }
  mark(seq: number, binding: string): string { return `${this.epoch}.${seq}.${tag(binding)}`; }
  /** The journal position a resume mark names, or null when it cannot resume here (the caller answers with a gap and a snapshot). */
  resume(from: string | null, binding: string): number | null {
    if (from === null) return null;
    const [epoch, seq, bound] = from.split('.'), position = Number(seq);
    return epoch === this.epoch && bound === tag(binding) && Number.isSafeInteger(position) && position <= this.head && !this.lost(position) ? position : null;
  }
  /** Entries after `seq` were dropped from the ring. */
  lost(seq: number): boolean { return seq < this.head && (this.ring[0]?.seq ?? this.head + 1) > seq + 1; }
  after(seq: number, limit: number): readonly Entry[] { const start = this.ring.findIndex(entry => entry.seq > seq); return start < 0 ? [] : this.ring.slice(start, start + limit); }
  /** Resolves when a publication beyond `seq` arrives, after `quietMs`, or on abort. */
  waitBeyond(seq: number, signal: AbortSignal, quietMs: number): Promise<void> {
    if (this.head > seq || signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); this.waiters = this.waiters.filter(waiter => waiter !== done); resolve(); };
      const timer = setTimeout(done, quietMs); timer.unref();
      this.waiters.push(done); signal.addEventListener('abort', done, { once: true });
    });
  }
}

/** Ports of one subscriber. `authorize` is the fresh scope read decision (null: denied); its binding names principal, company and ledger. */
export interface SurfaceSubscriberPorts {
  readonly journal: SurfaceJournal;
  authorize(): Promise<{ readonly binding: string; readonly kinds: readonly SurfaceSubscriptionKind[] } | null>;
  snapshot(kinds: readonly SurfaceSubscriptionKind[]): Promise<{ readonly items: Record<SurfaceSubscriptionKind, readonly string[]>; readonly truncated: boolean }>;
  emit(event: SurfaceSubscriptionEvent): void;
  /** Resolves when what was emitted reached a live socket; false: the connection is gone. */
  drained(): Promise<boolean>;
  readonly frameEvents: number;
  /** Largest serialized event one frame carries; a snapshot keeps the newest ids that fit and says `truncated`, a batch stays within it. */
  readonly eventBytes: number;
  readonly heartbeatMs: number;
  readonly signal: AbortSignal;
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** Newest-first ids, taken round-robin across kinds while the event still fits `budget` bytes. */
function fitted(view: { readonly items: Record<SurfaceSubscriptionKind, readonly string[]>; readonly truncated: boolean }, kinds: readonly SurfaceSubscriptionKind[],
  frame: (items: Record<SurfaceSubscriptionKind, readonly string[]>, truncated: boolean) => SurfaceSubscriptionEvent, budget: number): SurfaceSubscriptionEvent {
  const items = Object.fromEntries(SURFACE_SUBSCRIPTION_KINDS.map(kind => [kind, [] as string[]])) as Record<SurfaceSubscriptionKind, string[]>;
  let used = size(frame(items, true));
  for (let index = 0, added = true; added; index++) {
    added = false;
    for (const kind of kinds) {
      const id = view.items[kind][index]; if (id === undefined) continue;
      const cost = size(id) + (items[kind].length ? 1 : 0);
      if (used + cost > budget) continue;
      items[kind].push(id); used += cost; added = true;
    }
  }
  const total = kinds.reduce((sum, kind) => sum + view.items[kind].length, 0), kept = kinds.reduce((sum, kind) => sum + items[kind].length, 0);
  return frame(items, view.truncated || kept < total);
}
/** Pull model: the journal never waits for a subscriber; a subscriber holds at most one frame and a consumer that falls behind the ring
 * gets a bounded snapshot and that snapshot's position. Authorization is checked at start and again before every delivered batch. */
export async function followSurfaceSubscription(ports: SurfaceSubscriberPorts, from: string | null): Promise<FollowSurfaceEventsResult | null> {
  const { journal, signal } = ports;
  // A required frame that cannot fit (even an empty snapshot, or one change) is a typed capacity failure, never a clean stop.
  const send = (event: SurfaceSubscriptionEvent) => { if (size(event) > ports.eventBytes) throw ErrorRegistry.createError('RUNTIME_SERVICE_RESPONSE_LIMIT'); ports.emit(event); };
  const granted = await ports.authorize();
  if (!granted) return { schemaVersion: 1, end: 'denied', position: null };
  const snapshot = async (reason: 'start' | 'gap' | 'overflow') => {
    const seq = journal.latest, view = await ports.snapshot(granted.kinds), position = journal.mark(seq, granted.binding);
    send(fitted(view, granted.kinds, (items, truncated) => ({ type: 'snapshot', reason, position, truncated, items }), ports.eventBytes));
    return seq;
  };
  let seq = journal.resume(from, granted.binding);
  if (seq === null) seq = await snapshot(from === null ? 'start' : 'gap');
  else send({ type: 'resumed', position: journal.mark(seq, granted.binding) });
  for (;;) {
    if (!await ports.drained()) return null;
    await journal.waitBeyond(seq, signal, ports.heartbeatMs);
    if (signal.aborted) return { schemaVersion: 1, end: 'stopping', position: journal.mark(seq, granted.binding) };
    const fresh = await ports.authorize();
    if (!fresh || fresh.binding !== granted.binding || granted.kinds.some(kind => !fresh.kinds.includes(kind))) return { schemaVersion: 1, end: 'denied', position: null };
    if (journal.lost(seq)) { seq = await snapshot('overflow'); continue; }
    if (journal.latest === seq) { send({ type: 'heartbeat', position: journal.mark(seq, granted.binding) }); continue; }
    let bytes = 0;
    for (const entry of journal.after(seq, ports.frameEvents)) {
      if (granted.kinds.includes(entry.kind)) {
        // A publication that skipped revisions is a gap: a bounded snapshot and its position, never a seamless position past it.
        if (entry.missed) { if (bytes === 0) seq = await snapshot('gap'); break; }
        const event = { type: 'change', kind: entry.kind, id: entry.id, position: journal.mark(entry.seq, granted.binding) } as const, cost = size(event) + 1;
        if (bytes > 0 && bytes + cost > ports.eventBytes) break;
        send(event); bytes += cost;
      }
      seq = entry.seq;
    }
  }
}
