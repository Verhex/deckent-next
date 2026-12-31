import { z } from 'zod';
import { attemptIdentitySchema, identitySchema, TargetQueueError, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { ErrorRegistry, isCodedError } from '#platform/index.js';
import type { QueueReattemptView } from './queue-view.js';
import limits from './delivery-ask-limits.json' with { type: 'json' };

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const shownPart = z.union([z.strictObject({ identity: attemptIdentitySchema, targetKey: digest, target: z.string().min(1), outputDigest: digest }),
  z.strictObject({ commandId: identitySchema })]);
/** Before any surface asks a person about one part's delivery: `person` = they chose this part themselves; `offer` = a surface would open the card by itself.
 * `no` with `shown` binds one refusal to a preview or ticket. Permit and order tickets also leave the queue. */
export const deliveryAskSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, ask: z.enum(['person', 'offer', 'no']), shown: shownPart.optional() }).refine(part => !part.shown || part.ask === 'no').readonly();
/** What stands still until the asking person answers; a read, on the same witnessed terminal operation. An older service refuses the shape: then nothing is said. */
export const deliveryWaitingSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, ask: z.literal('waiting') }).readonly();
const waitingPartSchema = z.strictObject({ batch: z.string().regex(/^[a-f0-9]{64}$/).optional(), scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, commandId: identitySchema.nullable(), reason: z.string().regex(/^[a-z-]{1,40}$/u).nullable() }).readonly();
const waitingAnswerSchema = z.strictObject({ schemaVersion: z.literal(1), waiting: z.array(waitingPartSchema).readonly() });
/** `commandId`: the part's ticket is first on its target and others stand behind it; null: the part is ready, no ticket comes for it, and `reason` says why. */
export type WaitingDelivery = z.infer<typeof waitingPartSchema>;
export const waitingMax = limits.waitingMax;
export const waitingAnswer = (waiting: readonly WaitingDelivery[]) => waitingAnswerSchema.parse({ schemaVersion: 1, waiting: waiting.slice(0, limits.waitingMax) });
export type DeliveryAskCommand = z.infer<typeof deliveryAskSchema>;
/** Another part whose ticket is first on the branch and waits for a person: nothing behind it moves before that answer. */
const aheadSchema = z.strictObject({ scopeId: identitySchema, runId: identitySchema, taskId: identitySchema }).readonly();
export type PartAhead = z.infer<typeof aheadSchema>;
/** The parts whose accepted patch this one carries although their person said no to them or set them aside and they are not on the branch, and (`undone`) the parts delivered before this one that had put its change back, so that it comes back; `unknown` = the sealed records could not be read. */
export const carriedRefusalsSchema = z.union([z.literal('unknown'), z.array(z.strictObject({ taskId: identitySchema, how: z.enum(['declined', 'set-aside', 'undone']) }).readonly()).min(1).readonly()]);
export type CarriedRefusals = z.infer<typeof carriedRefusalsSchema>;
/** `asked`: the question is recorded and its card may open, on the part's own ticket when it has one. `delivering`: the job's permit carries the part and nothing
 * is asked (after a `no`: its delivery had already started). `declined`: whether the part's ticket left the queue, by this no or by the same no on its card. */
const deliveryAskAnswerSchema = z.union([
  z.strictObject({ state: z.literal('asked'), targetKey: digest.optional(), reason: z.string().regex(/^[a-z-]{1,40}$/u).nullable(), commandId: identitySchema.nullable(), ordered: z.literal(true).optional(), after: aheadSchema.optional(), carries: carriedRefusalsSchema.optional() }).readonly(),
  z.strictObject({ state: z.literal('published') }).readonly(),
  z.strictObject({ state: z.literal('declined'), dropped: z.boolean() }).readonly(),
  z.strictObject({ state: z.enum(['delivering', 'delivered']), after: aheadSchema.optional() }).readonly()]);
export type DeliveryAskAnswer = z.infer<typeof deliveryAskAnswerSchema>;
type Part = Readonly<{ scopeId: string; runId: string; taskId: string }>;
declare const recorded: unique symbol;
/** What every delivery card is built from. Only `deliveryAskClient` makes one, after the service recorded the question (a job without a permit has nothing to record). */
export type AskedDelivery = Part & Readonly<{ targetKey?: string; reason: string | null; commandId: string | null; /** The job carries a permit, so a no takes the part's ticket out of the queue. */ permit: boolean; after?: PartAhead | undefined; carries?: CarriedRefusals | undefined; [recorded]: true }>;
export type DeliveryAsk = Readonly<{ state: 'asked'; asked: AskedDelivery }> | Readonly<{ state: 'delivering' | 'delivered'; after?: PartAhead | undefined }>;
/** What a no did to the part's ticket: `started` = its delivery had begun, so nothing was taken back. */
export type DeliveryDecline = 'dropped' | 'none' | 'started' | 'published' | 'delivered';
export type DeliveryAskPort = ((part: Part, ask: 'person' | 'offer') => Promise<DeliveryAsk>) & Readonly<{ decline(part: Part, shown?: DeliveryAskCommand['shown']): Promise<DeliveryDecline> }>;
/** How long a no waits for its answer: a closing terminal sends it too, and a silent service must not hold that terminal. The service still carries out a request it took. */
export const declineBound = () => AbortSignal.timeout(limits.declineMs);

/** The terminal's read of the deliveries that wait for its person. */
export const waitingDeliveriesClient = (call: (operation: 'challengeTargetQueue', input: unknown) => Promise<unknown>, interactive: () => Promise<void>) => async (scopeId: string): Promise<readonly WaitingDelivery[]> => {
  await interactive(); return waitingAnswerSchema.parse(await call('challengeTargetQueue', deliveryWaitingSchema.parse({ schemaVersion: 1, scopeId, ask: 'waiting' }))).waiting; };
/** The service owns the record; this side only knows from the sealed Run whether the job carries a permit at all. Without the record there is no token, so no card. */
export function deliveryAskClient(ports: Readonly<{ carriesPermit(part: Part): Promise<boolean>; /** This installation delivers through the queue. */ queued(): Promise<boolean>; interactive(): Promise<void>;
  /** An installation without a work target has no queue, so no permit can deliver there: the record is written, and what the part carries read, here instead. */ direct(part: Part, ask: 'person' | 'no'): Promise<CarriedRefusals | null>; /** The same read for a job without a permit, which needs no record. */ carries(part: Part): Promise<CarriedRefusals | null>; call(operation: 'challengeTargetQueue', input: unknown, delivery?: undefined, signal?: AbortSignal): Promise<unknown> }>): DeliveryAskPort {
  const send = async (part: Part, ask: DeliveryAskCommand['ask'], signal?: AbortSignal, shown?: DeliveryAskCommand['shown']) => deliveryAskAnswerSchema.parse(await ports.call('challengeTargetQueue', deliveryAskSchema.parse({ schemaVersion: 1, ...part, ask, ...(shown ? { shown } : {}) }), undefined, signal));
  const question = async ({ scopeId, runId, taskId }: Part, ask: 'person' | 'offer'): Promise<DeliveryAsk> => {
    const asked = (permit: boolean, reason: string | null, commandId: string | null, after?: PartAhead, carries?: CarriedRefusals | null, targetKey?: string): DeliveryAsk => Object.freeze({ state: 'asked', asked: Object.freeze({ scopeId, runId, taskId, reason, commandId, permit, ...(targetKey ? { targetKey } : {}), ...(after ? { after } : {}), ...(carries ? { carries } : {}) }) as AskedDelivery });
    if (!await ports.carriesPermit({ scopeId, runId, taskId })) {
      const carries = await ports.carries({ scopeId, runId, taskId }).catch(() => 'unknown' as const);
      // Keep the preview available during an outage. A refusal still requires a witnessed, bound service reply.
      try {
        if (!await ports.queued()) return asked(false, null, null, undefined, carries);
        await ports.interactive();
        const answer = await send({ scopeId, runId, taskId }, ask, declineBound());
        if (answer.state === 'asked') return asked(!!answer.ordered, null, answer.commandId, undefined, carries, answer.targetKey);
        return answer.state === 'delivering' ? answer : asked(false, null, null, undefined, carries);
      } catch { return asked(false, null, null, undefined, carries); }
    }
    await ports.interactive();
    try {
      const answer = await send({ scopeId, runId, taskId }, ask);
      if (answer.state === 'declined' || answer.state === 'published') throw new TargetQueueError('QUEUE_CONFLICT');
      return answer.state === 'asked' ? asked(true, answer.reason, answer.commandId, answer.after, answer.carries, answer.targetKey) : answer;
    } catch (cause) {
      if (!isCodedError(cause, 'QUEUE_WORK_TARGET_REQUIRED')) throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED', { cause });
      return asked(true, null, null, undefined, await ports.direct({ scopeId, runId, taskId }, 'person'));
    }
  };
  return Object.assign(question, { async decline({ scopeId, runId, taskId }: Part, shown?: DeliveryAskCommand['shown']): Promise<DeliveryDecline> {
    if (!shown && !await ports.carriesPermit({ scopeId, runId, taskId }) && !await ports.queued()) return 'none';
    await ports.interactive();
    try {
      const answer = await send({ scopeId, runId, taskId }, 'no', declineBound(), shown);
      if (shown && answer.state === 'asked') throw new TargetQueueError('QUEUE_CONFLICT');
      if (answer.state === 'delivered' || answer.state === 'published') return answer.state;
      return answer.state === 'asked' ? 'none' : answer.state !== 'declined' ? 'started' : answer.dropped ? 'dropped' : 'none';
    } catch (cause) {
      if (shown || !isCodedError(cause, 'QUEUE_WORK_TARGET_REQUIRED')) throw cause;
      await ports.direct({ scopeId, runId, taskId }, 'no'); return 'none';
    }
  } });
}

/** What the permit's owner needs from the queue to answer for one part. */
export interface PartQueue {
  /** Check the shown patch first. Only a ticket still before its effect may use the returned writer. */
  shown?: { commandId?: string; bind(identity: TargetQueueRecord['request']['identity'], ticket?: TargetQueueRecord): Promise<() => Promise<void>> };
  /** The queue key of the target a delivery goes to now; null = not known. */
  target(): Promise<string | null>;
  /** The ticket whose turn it is on this one's target. */
  front(record: TargetQueueRecord): Promise<TargetQueueRecord | undefined>;
  /** Takes a ticket out of the queue before its effect starts. */
  drop(record: TargetQueueRecord): Promise<'dropped' | 'none' | 'started'>;
  reattempt(record: TargetQueueRecord): Promise<QueueReattemptView | undefined>;
  /** Whether the service still has time to prepare a ticket it has not submitted yet. */
  preparing(): boolean;
}
/** One part is either being asked about or being delivered under its permit, never both: the first one in decides, in the one service process that does both. */
export function deliveryParts(leaseMs: number) {
  const waitMs = limits.preparingLeases * leaseMs, busy = new Map<string, Readonly<{ by: 'ask' | 'permit'; /** The permit's decision is sealed: from here the part is being delivered. */ begun: () => boolean; settled: Promise<void>; done: Promise<void> }>>(), waiting = new Map<string, number>();
  const keyOf = ({ scopeId, runId, taskId }: Part) => JSON.stringify([scopeId, runId, taskId]);
  const hold = async <T>(key: string, by: 'ask' | 'permit', work: (begin: () => void) => Promise<T>): Promise<T> => {
    let release!: () => void, settle!: () => void, begun = false; const settled = new Promise<void>(resolve => { settle = resolve; });
    busy.set(key, { by, begun: () => begun, settled, done: new Promise<void>(resolve => { release = resolve; }) });
    try { return await work(() => { begun = true; settle(); }); } finally { busy.delete(key); settle(); release(); }
  };
  return {
    async deliver<T>(part: Part, work: (begin: () => void) => Promise<T>): Promise<T> {
      if (busy.has(keyOf(part))) throw new TargetQueueError('QUEUE_TARGET_BUSY');
      return hold(keyOf(part), 'permit', work);
    },
    async ask(part: Part, work: (preparing: () => boolean) => Promise<DeliveryAskAnswer>): Promise<DeliveryAskAnswer> {
      const key = keyOf(part);
      for (let holder = busy.get(key); holder; holder = busy.get(key)) { // a permit's request that is still being checked may be refused: its answer comes first
        if (holder.by === 'permit') { await holder.settled; if (holder.begun()) return { state: 'delivering' }; } else await holder.done;
      }
      let awaited = false;
      const answer = await hold(key, 'ask', () => work(() => { awaited = true; const since = waiting.get(key) ?? Date.now(); waiting.set(key, since); return Date.now() - since < waitMs; }));
      if (!awaited || answer.state !== 'delivering') waiting.delete(key);
      return answer;
    },
  };
}
export type AskPart = (command: DeliveryAskCommand, principal: VerifiedPrincipal, policyRevision: string, queue: PartQueue) => Promise<DeliveryAskAnswer>;
