import { createHash } from 'node:crypto';
import { TargetQueueError, encodeCommandProjection, targetBindingSchema, type TargetBinding } from '#domain/index.js';
export function targetQueueKey(input: TargetBinding): string {
  const binding = targetBindingSchema.parse(input);
  // An adapter upgrade cannot create a second physical writer queue for the same resource.
  return createHash('sha256').update(encodeCommandProjection('target-queue:1', { installationId: binding.installationId,
    adapterId: binding.adapter.id, resourceBinding: binding.resourceBinding, target: binding.target })).digest('hex');
}
/** One holder per target key. A service turn skips a held key; a human request waits for the bounded service turn holding its key instead of
 * being refused for the service's own housekeeping (PR #97 CI: a consented execute met the batch-window turn). It waits for the open terminal's own `permit` request too, which repeats by itself. A second request stays BUSY; a person's no (`drop`) waits for every holder. */
export function targetKeyLock() {
  const held = new Map<string, { by: 'turn' | 'permit' | 'request' | 'drop'; released: Promise<void> }>();
  const lock = async <T>(key: string, work: () => Promise<T>, by: 'turn' | 'permit' | 'request' | 'drop' = 'turn'): Promise<T> => {
    for (let holder = held.get(key); holder && (by === 'drop' || by === 'request' && holder.by !== 'request' || by === 'permit' && holder.by === 'turn'); holder = held.get(key)) await holder.released;
    if (held.has(key)) throw new TargetQueueError('QUEUE_TARGET_BUSY');
    let release!: () => void; held.set(key, { by, released: new Promise<void>(resolve => { release = resolve; }) });
    try { return await work(); } finally { held.delete(key); release(); }
  };
  return { held: held as ReadonlyMap<string, unknown>, lock };
}
