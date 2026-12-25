import { encodeCommandProjection, TargetQueueError, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { prepareTargetBatch, type TargetBatch } from './target-batch.js';
import { queueExecuteSchema, queueExecutionSchema, queueQuerySchema, type QueueQuery } from './queue-protocol.js';
import { TargetBatchExecutor, type TargetBatchEffects, type TargetBatchExecution } from './batch-execution.js';
import type { BatchTerminalWitness } from './batch-confirmation.js';
import type { TargetQueueApplication, TargetQueueBounds, TargetQueueStore } from './target-queue.js';
/** The answer of a job permit for one ticket (owner 373): `decide` seals it before any effect, `assert` checks every condition again. Both refuse by throwing.
 * `refuse` keeps the person's no for the ticket's part (nothing for a job without a permit, which `concerns` tells). */
export interface QueuePermit { refuse(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void>; concerns(record: TargetQueueRecord): Promise<boolean>;
  assert(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<unknown>; decide(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> }

/** SEC-002: the no of a person on a delivery card. It stops the permit in this service at once and is then kept in the sealed audit; when it cannot be
 * kept, the person is told (`QUEUE_DECLINE_NOT_SAVED`) and the permit stays stopped here. */
export function permitRefusals() {
  const refused = new Set<string>(), key = ({ request: { identity: { scopeId, runId, taskId } } }: TargetQueueRecord) => encodeCommandProjection('permit-part:1', { scopeId, runId, taskId });
  return {
    /** Why the permit may not deliver this ticket now: its person said no to the part, or has a card open for it. */
    stopped: (record: TargetQueueRecord, open: readonly TargetBatch[]): 'refused' | 'card-open' | null => refused.has(key(record)) ? 'refused' : open.some(batch => batch.expiresAt > Date.now()
      && batch.items.some(item => item.scopeId === record.request.identity.scopeId && item.commandId === record.request.commandId)) ? 'card-open' : null,
    /** `card` = the declined card; null = the service no longer knows it, so every waiting part of a permit in this scope is held. */
    async record(permit: QueuePermit | undefined, scopeId: string, card: TargetBatch | null, pending: () => Promise<readonly TargetQueueRecord[]>, c: Readonly<{ queue: TargetQueueStore; principal: VerifiedPrincipal; document: Readonly<{ revision: string }> }>) {
      if (!permit) return;
      const parts = card ? card.items.map(item => c.queue.load(item.scopeId, item.commandId)!) : (await pending()).filter(row => row.request.identity.scopeId === scopeId && row.state === 'awaiting-confirmation');
      let failure: unknown = null;
      for (const record of parts) {
        if (card) { refused.add(key(record)); try { await permit.refuse(record, c.principal, c.document.revision); } catch (cause) { failure ??= cause; } }
        else if (await permit.concerns(record).catch(() => true)) { refused.add(key(record)); failure ??= new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED'); }
      }
      if (failure) throw ErrorRegistry.createError('QUEUE_DECLINE_NOT_SAVED', { cause: failure });
    },
  };
}
/** One waiting ticket under its job's permit. Only the front ticket of the target and never a batch, so another job's ticket is not carried along. The same
 * live terminal and every permit condition are checked again before the publication and before the adoption; the decision is sealed before either. */
export async function deliverUnderPermit(permit: QueuePermit | undefined, input: Readonly<{ scopeId: string; commandId: string; pending: readonly TargetQueueRecord[];
  context: Readonly<{ app: TargetQueueApplication; queue: TargetQueueStore; bounds: TargetQueueBounds; principal: VerifiedPrincipal; document: Readonly<{ revision: string }>;
    config: Readonly<{ targetQueue: Readonly<{ ttlMs: number }> }> }>;
  /** The person's no or open card for this ticket, as this service knows it now. */ stopped(record: TargetQueueRecord): 'refused' | 'card-open' | null;
  witness: BatchTerminalWitness; live(): Promise<BatchTerminalWitness | null>; effects(consent: () => Promise<void>): Promise<TargetBatchEffects> }>): Promise<TargetBatchExecution> {
  if (!permit) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'off' } });
  const { context: c, scopeId, commandId, witness } = input, now = Date.now();
  const batch = prepareTargetBatch(input.pending, 'publish', { ...c.bounds, batchSize: 1 }, now, now + c.config.targetQueue.ttlMs), item = batch.items[0]!, record = c.queue.load(scopeId, commandId);
  if (item.commandId !== commandId || item.scopeId !== scopeId || record?.revision !== item.revision) throw new TargetQueueError('QUEUE_CONFLICT');
  const free = () => { const stop = input.stopped(record);
    if (stop) throw stop === 'refused' ? ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: stop } }) : new TargetQueueError('QUEUE_TARGET_BUSY'); };
  free();
  const consent = async () => {
    free();
    const live = await input.live();
    if (!live || live.processStart !== witness.processStart || live.terminal !== witness.terminal) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    await permit.assert(record, c.principal);
  };
  const effects = await input.effects(consent);
  await permit.decide(record, c.principal, c.document.revision);
  return new TargetBatchExecutor(c.app, c.queue, effects, { assert: consent }, Date.now).execute(batch, { ...batch, operation: 'adopt' });
}
/** The terminal's request for one waiting ticket. It carries no consent; the service decides or refuses. */
export function permitDeliveryClient(call: (operation: 'executeTargetQueue', input: unknown) => Promise<unknown>, interactive: () => Promise<void>) {
  return async (input: QueueQuery): Promise<TargetBatchExecution> => { await interactive();
    return queueExecutionSchema.parse(await call('executeTargetQueue', queueExecuteSchema.parse({ ...queueQuerySchema.parse(input), permit: true }))) as TargetBatchExecution; };
}
