import { TargetQueueError, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { prepareTargetBatch, type TargetBatch } from './target-batch.js';
import { queueExecuteSchema, queueExecutionSchema, queueQuerySchema, type QueueQuery } from './queue-protocol.js';
import { TargetBatchExecutor, type TargetBatchEffects, type TargetBatchExecution } from './batch-execution.js';
import type { BatchTerminalWitness } from './batch-confirmation.js';
import type { AskPart, DeliveryAskAnswer, DeliveryAskCommand, PartQueue } from './delivery-ask.js';
import type { TargetQueueApplication, TargetQueueBounds, TargetQueueStore } from './target-queue.js';
/** The answer of a job permit for one ticket (owner 373): `decide` seals it before any effect, `assert` checks every condition again. Both refuse by throwing.
 * `asked` records, for good, that the person was asked about the ticket's part (nothing for a job without a permit); `ask` does it for a part before its card. */
export interface QueuePermit { readonly ask: AskPart; asked(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void>;
  assert(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<unknown>; decide(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> }

/** Before a delivery card opens: every part on it leaves its job's permit. However the card ends (a no, no answer, a killed terminal, a restart), only the
 * person delivers the part from then on. Without the record there is no card. */
export async function recordAsked(permit: QueuePermit | undefined, batch: TargetBatch, c: Readonly<{ queue: TargetQueueStore; principal: VerifiedPrincipal; document: Readonly<{ revision: string }> }>): Promise<void> {
  if (!permit) return;
  try { for (const item of batch.items) await permit.asked(c.queue.load(item.scopeId, item.commandId)!, c.principal, c.document.revision); }
  catch (cause) { throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED', { cause }); }
}
/** The question about one part, before any card of it: the permit's owner answers from the queue as it is now. */
export async function askForPart(permit: QueuePermit | undefined, command: DeliveryAskCommand, c: Readonly<{ principal: VerifiedPrincipal; document: Readonly<{ revision: string }> }>,
  queue: Pick<PartQueue, 'reattempt' | 'preparing'> & Readonly<{ pending(): Promise<readonly TargetQueueRecord[]> }>): Promise<DeliveryAskAnswer> {
  if (!permit) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
  return permit.ask(command, c.principal, c.document.revision, { ...queue,
    front: async record => (await queue.pending()).find(row => row.key === record.key)?.request.commandId === record.request.commandId });
}
/** One waiting ticket under its job's permit. Only the front ticket of the target and never a batch, so another job's ticket is not carried along. The same
 * live terminal and every permit condition are checked again before the publication and before the adoption; the decision is sealed before either. */
export async function deliverUnderPermit(permit: QueuePermit | undefined, input: Readonly<{ scopeId: string; commandId: string; pending: readonly TargetQueueRecord[];
  context: Readonly<{ app: TargetQueueApplication; queue: TargetQueueStore; bounds: TargetQueueBounds; principal: VerifiedPrincipal; document: Readonly<{ revision: string }>;
    config: Readonly<{ targetQueue: Readonly<{ ttlMs: number }> }> }>;
  witness: BatchTerminalWitness; live(): Promise<BatchTerminalWitness | null>; effects(consent: () => Promise<void>): Promise<TargetBatchEffects> }>): Promise<TargetBatchExecution> {
  if (!permit) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'off' } });
  const { context: c, scopeId, commandId, witness } = input, now = Date.now();
  const batch = prepareTargetBatch(input.pending, 'publish', { ...c.bounds, batchSize: 1 }, now, now + c.config.targetQueue.ttlMs), item = batch.items[0]!, record = c.queue.load(scopeId, commandId);
  if (item.commandId !== commandId || item.scopeId !== scopeId || record?.revision !== item.revision) throw new TargetQueueError('QUEUE_CONFLICT');
  const consent = async () => {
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
