import { sameAttemptIdentity, type AttemptIdentity, type TargetBinding, QUEUE_AHEAD_REMOVED, queueApprover, queueTerminal, sameQueueDelivery, TargetQueueError, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { ErrorRegistry, isCodedError } from '#platform/index.js';
import { prepareTargetBatch, type TargetBatch } from './target-batch.js';
import { queueExecuteSchema, queueExecutionSchema, queueQuerySchema, type QueueQuery } from './queue-protocol.js';
import { TargetBatchExecutor, type TargetBatchEffects, type TargetBatchExecution } from './batch-execution.js';
import { targetQueueKey, type targetKeyLock } from './queue-key.js';
import type { BatchPeer, TargetBatchConfirmation, BatchTerminalWitness } from './batch-confirmation.js';
import type { AskPart, CarriedRefusals, DeliveryAskAnswer, DeliveryAskCommand, PartQueue, WaitingDelivery } from './delivery-ask.js';
import type { TargetQueueDriver } from './queue-driver.js';
import type { OrderWindow, TargetQueueApplication, TargetQueueBounds, TargetQueueStore } from './target-queue.js';
/** The answer of a job permit for one ticket (owner 373): `decide` seals it before any effect, `assert` checks every condition again. Both refuse by throwing.
 * `asked` records, for good, that the person was asked about the ticket's part (nothing for a job without a permit); `ask` does it for a part before its card.
 * `declined` records the person's no on a ticket's card; `carried` names the refused parts whose change the ticket's part carries.
 * `carries`: the ticket's job has a permit. `setAside`: its person set this part aside or said no to it after the ticket was made. `cardRows`: the tickets one card may name. */
export interface QueuePermit {
  ordered?(record: TargetQueueRecord, principal: VerifiedPrincipal): Pick<OrderWindow, 'commandId' | 'expiresAt'> & { orderDigest: string } | null;
  declinedDelivery?(identity: TargetQueueRecord['request']['identity'], key: string, outputDigest: string): boolean;
  sensitivity?(paths: readonly string[], instruction: boolean): Promise<{ reasons: string[]; digest: string }>;
  askSensitive?(identity: TargetQueueRecord['request']['identity'], principal: VerifiedPrincipal, revision: string): Promise<void>;
  checkOrder?(identity: TargetQueueRecord['request']['identity'], principal: VerifiedPrincipal, target: string, revision: string, paths: readonly string[], approved?: string, instruction?: boolean): Promise<{ run: { graph: { tasks: readonly { id: string; dependencies: readonly (string | { startFrom?: string | undefined })[] }[] } } }>;
  sentence?(record: TargetQueueRecord, principal: VerifiedPrincipal, action: 'assert' | 'consume' | { orderDigest: string; wordsDigest: string; expiresAt: number; sensitive?: { batch: string; reason: string } }): Promise<void>;
  carries(record: TargetQueueRecord): Promise<boolean>; setAside(record: TargetQueueRecord): boolean; cardRows(rows: readonly TargetQueueRecord[]): Promise<readonly TargetQueueRecord[]>; readonly ask: AskPart; /** The deliveries that stand still until this person answers; it writes nothing. */ waiting(scopeId: string, principal: VerifiedPrincipal, from: Readonly<{ pending: readonly TargetQueueRecord[]; runs: readonly Readonly<{ scopeId: string; runId: string; grantedBy: Readonly<{ id: string; issuer: string; subject: string }> }>[] }>): Promise<readonly WaitingDelivery[]>; asked(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void>;
  declined(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void>; carried(record: TargetQueueRecord): Promise<CarriedRefusals | null>;
  assert(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<unknown>; decide(record: TargetQueueRecord, principal: VerifiedPrincipal, policyRevision: string): Promise<void> }

/** Before a delivery card opens: every part on it leaves its job's permit. However the card ends (a no, no answer, a killed terminal, a restart), only the
 * person delivers the part from then on. Without the record there is no card. */
export async function recordAsked(permit: QueuePermit | undefined, batch: TargetBatch, c: Readonly<{ queue: TargetQueueStore; principal: VerifiedPrincipal; document: Readonly<{ revision: string }> }>): Promise<void> {
  if (!permit) return;
  try { for (const item of batch.items) await permit.asked(c.queue.load(item.scopeId, item.commandId)!, c.principal, c.document.revision); }
  catch (cause) { throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED', { cause }); }
}
/** The question about one part, before any card of it: the permit's owner answers from the queue as it is now. */
export async function askForPart(permit: QueuePermit | undefined, command: DeliveryAskCommand,
  c: Readonly<{ principal: VerifiedPrincipal; document: Readonly<{ revision: string }>; target: { current?(): Promise<TargetBinding> }; accepted(identity: AttemptIdentity): Promise<{ outputDigest: string }> }>,
  queue: Pick<PartQueue, 'reattempt' | 'preparing' | 'drop'> & Readonly<{ pending(): Promise<readonly TargetQueueRecord[]>; peer: BatchPeer; confirmation: TargetBatchConfirmation; lock: ReturnType<typeof targetKeyLock>['lock'] }>): Promise<DeliveryAskAnswer> {
  if (!permit) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
  const { shown } = command, target = await c.target.current?.().catch(() => undefined), key = target && targetQueueKey(target);
  const front = async (record: TargetQueueRecord) => (await queue.pending()).find(row => row.key === record.key);
  if (shown) {
    if (!target || !key) throw new TargetQueueError('QUEUE_CONFLICT');
    // Read the ticket, check the patch, record and remove under one lock, including when another terminal won it first.
    return queue.lock(key, async () => permit.ask(command, c.principal, c.document.revision, { ...queue, front, target: async () => key,
      shown: { ...('commandId' in shown ? { commandId: shown.commandId } : {}), async bind(identity, ticket) {
        const current = await c.target.current?.();
        if (!current || targetQueueKey(current) !== key) throw new TargetQueueError('QUEUE_CONFLICT');
        const { outputDigest } = await c.accepted(identity);
        const matches = 'commandId' in shown ? ticket?.request.commandId === shown.commandId
          : sameAttemptIdentity(identity, shown.identity) && shown.outputDigest === outputDigest && shown.targetKey === key && shown.target === target.target.id;
        if (!matches || ticket && ticket.request.outputDigest !== outputDigest) throw new TargetQueueError('QUEUE_CONFLICT');
        return () => queue.confirmation.declinePart(queue.peer, target, identity, outputDigest);
      } },
    }), 'drop');
  }
  const answer = await permit.ask(command, c.principal, c.document.revision, { ...queue, front, target: async () => key ?? null,
    drop: record => queue.lock(record.key, () => queue.drop(record), 'drop') });
  return answer.state === 'asked' && !answer.commandId && key ? { ...answer, targetKey: key } : answer;
}
type DropContext = Readonly<{ app: TargetQueueApplication; queue: Pick<TargetQueueStore, 'load'>; principal: VerifiedPrincipal }>;
const RESERVED = ['revalidating', 'verifying', 'awaiting-confirmation'], BEFORE_EFFECT = ['queued', ...RESERVED];
/** A ticket its person said no to leaves the queue; one whose effect started is never touched. The reserved tickets behind it were prepared on its change, so they stop
 * too, with that reason: the service prepares its own again on the branch as it is, a person prepares theirs. The caller holds the target's lock. */
export async function dropTicket(c: DropContext, record: TargetQueueRecord, pending: readonly TargetQueueRecord[]): ReturnType<PartQueue['drop']> {
  const current = c.app.current(record);
  if (current.state === 'cancelled') return 'dropped'; // a service turn that read the kept no took it out while this one waited for the target
  if (queueTerminal(current.state)) return 'none';
  if (!BEFORE_EFFECT.includes(current.state)) return 'started';
  await c.app.cancel(current, c.principal);
  if (current.ownerInstance !== null) for (const row of pending) {
    const behind = c.app.current(row);
    if (behind.key === current.key && behind.ordinal > current.ordinal && behind.epoch === current.epoch && RESERVED.includes(behind.state)) c.app.transition(behind, { state: 'parked', reason: QUEUE_AHEAD_REMOVED });
  }
  return 'dropped';
}
type DeclineTickets = { operation: TargetBatch['operation'] | 'deliver'; items: readonly { scopeId: string; commandId: string }[] };
// Still under the answer lock, before any service turn can resume a ticket whose no could not be sealed.
export function parkUnrecordedDecline(c: DropContext, batch: DeclineTickets) {
  if (batch.operation === 'rollback') return;
  for (const item of batch.items) {
    const row = c.queue.load(item.scopeId, item.commandId);
    if (row && BEFORE_EFFECT.includes(row.state)) c.app.transition(row, { state: 'parked', reason: 'WORK_PERMIT_HOLD' });
  }
}
/** The batch decision keeps every no. Permit and order tickets also leave the queue. Other tickets wait for individual cards. */
export async function dropDeclined(permit: QueuePermit | undefined, c: DropContext & Readonly<{ document: Readonly<{ revision: string }> }>, batch: DeclineTickets, snapshot: () => Promise<readonly TargetQueueRecord[]>, lock: (key: string, work: () => Promise<void>) => Promise<void>): Promise<void> {
  if (batch.operation === 'rollback') return;
  const [item] = batch.items, first = item && c.queue.load(item.scopeId, item.commandId);
  if (!permit || !first) return;
  const drop = async () => {
    const ours: TargetQueueRecord[] = [];
    for (const { scopeId, commandId } of batch.items) { const record = c.queue.load(scopeId, commandId); if (record && (await permit.carries(record) || permit.ordered?.(record, c.principal))) ours.push(record); }
    for (const record of ours) await permit.declined(record, c.principal, c.document.revision); // the ticket leaves only after its no is kept
    await lock(first.key, async () => { const pending = await snapshot(); for (const { request } of ours) { const record = c.queue.load(request.identity.scopeId, request.commandId); if (record) await dropTicket(c, record, pending); } });
  };
  await drop().catch(() => undefined);
}
/** What the exact batch card must say about one ticket before the yes; nothing for a rollback or a job without a permit. */
export async function cardCarries(permit: QueuePermit | undefined, record: TargetQueueRecord, operation: TargetBatch['operation']): Promise<Readonly<{ carries?: CarriedRefusals }>> {
  const carries = operation === 'rollback' ? null : await permit?.carried(record); return carries ? { carries } : {};
}
/** The tickets one card may name: a part of a job with a permit stands alone, and a part its person set aside is never carried along. */
export async function cardRows(permit: QueuePermit | undefined, rows: readonly TargetQueueRecord[], operation: TargetBatch['operation'], size: number): Promise<readonly TargetQueueRecord[]> {
  return !permit || operation === 'rollback' ? rows : permit.cardRows(rows.slice(0, size));
}
/** The same at the yes: a part set aside since the card was drawn does not go with it. */
export async function assertCardRows(permit: QueuePermit | undefined, c: DropContext, batch: TargetBatch): Promise<void> {
  const rows = batch.items.map(item => c.queue.load(item.scopeId, item.commandId)).filter(row => row !== null);
  if (rows.length !== batch.items.length || (await cardRows(permit, rows, batch.operation, rows.length)).length !== rows.length) throw new TargetQueueError('QUEUE_CONFLICT');
}
/** One shown card as the service drew it: what it said about the refused parts of each ticket is part of what its yes answers. */
export interface ShownCard { readonly batch: TargetBatch; carries?: readonly Readonly<{ carries?: CarriedRefusals }>[] }
/** The service's own last read, awaited after every other check and right before each effect: anything other than what the card said, also from or to unknown, needs the current card. */
export async function assertShown(permit: QueuePermit | undefined, c: DropContext, card: ShownCard): Promise<void> {
  await assertCardRows(permit, c, card.batch);
  const now = await Promise.all(card.batch.items.map(item => cardCarries(permit, c.queue.load(item.scopeId, item.commandId)!, card.batch.operation)));
  if (JSON.stringify(now) !== JSON.stringify(card.carries)) throw ErrorRegistry.createError('DELIVERY_CARD_CHANGED');
}
/** The terminal's side of that refusal: nothing took effect, so the same delivery asks again with the current card. Each round needs new answers. */
export async function askCurrent<T>(work: () => Promise<T>): Promise<T> {
  for (;;) try { return await work(); } catch (error) { if (!isCodedError(error, 'DELIVERY_CARD_CHANGED')) throw error; }
}
/** Every service turn, so also after a restart: a part set aside or declined since its ticket was made is taken out. True when a ticket left. */
export async function dropSetAside(permit: QueuePermit | undefined, c: DropContext, records: readonly TargetQueueRecord[]): Promise<boolean> {
  let dropped = false;
  for (const record of permit ? records : []) if (queueApprover(record.request).id === c.principal.id && c.principal.scopeIds.includes(record.request.identity.scopeId) && permit!.setAside(record)) dropped = await dropTicket(c, record, records) === 'dropped' || dropped;
  return dropped;
}
/** Every service turn: two open tickets of one delivery, from before the queue kept one. The one whose effect started stays, otherwise the first; another leaves only before its own effect
 * and once nothing behind it was prepared on it, so no other ticket stops with it. A re-attempt's ticket never leaves here: the first job's card finds its part by it. True when a ticket left. */
export async function dropRepeated(c: DropContext, records: readonly TargetQueueRecord[]): Promise<boolean> {
  let dropped = false;
  for (const record of [...records].reverse()) {
    const { request } = record, own = queueApprover(request), kept = records.some(row => row !== record && row.key === record.key && sameQueueDelivery(row.request, request) && row.request.replacesCommandId === request.replacesCommandId && (row.ordinal < record.ordinal || !BEFORE_EFFECT.includes(row.state)));
    if (!kept || request.reattempt || own.id !== c.principal.id || own.issuer !== c.principal.issuer || own.subject !== c.principal.subject || !c.principal.scopeIds.includes(request.identity.scopeId)) continue;
    const current = c.app.current(record);
    if (!BEFORE_EFFECT.includes(current.state) || current.ownerInstance !== null && records.some(row => { const behind = c.app.current(row); return behind.ordinal > current.ordinal && behind.epoch === current.epoch && RESERVED.includes(behind.state); })) continue;
    await c.app.cancel(current, c.principal); dropped = true;
  }
  return dropped;
}
type PermitDelivery = Readonly<{ scopeId: string; commandId: string; pending: readonly TargetQueueRecord[];
  passing?: { driver(): Promise<TargetQueueDriver>; invalidate(): void } | null;
  context: Readonly<{ app: TargetQueueApplication; queue: TargetQueueStore; bounds: TargetQueueBounds; principal: VerifiedPrincipal; document: Readonly<{ revision: string }>;
    config: Readonly<{ targetQueue: Readonly<{ ttlMs: number }> }> }>;
  effects(consent: () => Promise<void>): Promise<TargetBatchEffects>; /** The decision is sealed and the delivery starts. */ begin?(): void } & ({ witness: BatchTerminalWitness; live(): Promise<BatchTerminalWitness | null> } | { readonly sealedOrder: Pick<OrderWindow, 'commandId' | 'expiresAt'> })>;
/** The terminal request and any change of priority share the target lock. Only the requested verified probe can pass. */
export async function deliverUnderPermit(permit: QueuePermit | undefined, input: PermitDelivery): Promise<TargetBatchExecution> {
  if (!permit) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'off' } });
  const { context: c, scopeId, commandId, pending, passing } = input;
  const requested = pending.find(row => row.request.identity.scopeId === scopeId && row.request.commandId === commandId);
  if (!passing || requested === pending[0] || requested?.schedule?.role !== 'probe') return deliverFirst(permit, input);
  const driver = await passing.driver();
  const release = await driver.pass(pending, permit, c.principal, c.document.revision, requested);
  if (!release) throw new TargetQueueError('QUEUE_CONFLICT');
  try {
    passing.invalidate();
    const head = c.queue.head(requested.key);
    if (!head) throw new TargetQueueError('QUEUE_CONFLICT');
    return await deliverFirst(permit, { ...input, pending: [head] });
  } finally { release(); }
}
/** One ticket, never a batch. Recheck the sealed sentence or live terminal and permit before publication and adoption. */
async function deliverFirst(permit: QueuePermit, input: PermitDelivery): Promise<TargetBatchExecution> {
  const { context: c, scopeId, commandId } = input, now = Date.now();
  const order = 'sealedOrder' in input ? { ...input.sealedOrder, ttlMs: c.config.targetQueue.ttlMs } : undefined;
  const batch = prepareTargetBatch(input.pending, 'publish', { ...c.bounds, batchSize: 1 }, now, now + c.config.targetQueue.ttlMs, order), item = batch.items[0]!, record = c.queue.load(scopeId, commandId);
  if (item.commandId !== commandId || item.scopeId !== scopeId || record?.revision !== item.revision) throw new TargetQueueError('QUEUE_CONFLICT');
  const sentence = (action: 'assert' | 'consume') => {
    if (!permit.sentence) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return permit.sentence(record, c.principal, action);
  };
  const consent = async () => {
    if ('sealedOrder' in input) return sentence('assert');
    const { witness } = input, live = await input.live();
    if (!live || live.processStart !== witness.processStart || live.terminal !== witness.terminal) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    await permit.assert(record, c.principal);
  };
  const effects = await input.effects(consent);
  if ('sealedOrder' in input) await sentence('consume'); else await permit.decide(record, c.principal, c.document.revision);
  input.begin?.();
  return new TargetBatchExecutor(c.app, c.queue, effects, { assert: consent, ...(order ? { order } : {}) }, Date.now).execute(batch, { ...batch, operation: 'adopt' });
}
/** The terminal's request for one waiting ticket. It carries no consent; the service decides or refuses. */
export function permitDeliveryClient(call: (operation: 'executeTargetQueue', input: unknown) => Promise<unknown>, interactive: () => Promise<void>) {
  return async (input: QueueQuery): Promise<TargetBatchExecution> => { await interactive();
    return queueExecutionSchema.parse(await call('executeTargetQueue', queueExecuteSchema.parse({ ...queueQuerySchema.parse(input), permit: true }))) as TargetBatchExecution; };
}
