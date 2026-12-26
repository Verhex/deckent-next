import { z } from 'zod';
import { identitySchema, TargetQueueError, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { ErrorRegistry, isCodedError } from '#platform/index.js';
import type { QueueReattemptView } from './queue-view.js';
import limits from './delivery-ask-limits.json' with { type: 'json' };

/** Before any surface asks a person about one part's delivery: `person` = they chose this part themselves; `offer` = a surface would open the card by itself. */
export const deliveryAskSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, ask: z.enum(['person', 'offer']) }).readonly();
export type DeliveryAskCommand = z.infer<typeof deliveryAskSchema>;
/** `asked`: the question is recorded and its card may open, on the part's own ticket when it has one. `delivering`: the job's permit carries the part and nothing is asked. */
const deliveryAskAnswerSchema = z.union([
  z.strictObject({ state: z.literal('asked'), reason: z.string().regex(/^[a-z-]{1,40}$/u).nullable(), commandId: identitySchema.nullable() }).readonly(),
  z.strictObject({ state: z.enum(['delivering', 'delivered']) }).readonly()]);
export type DeliveryAskAnswer = z.infer<typeof deliveryAskAnswerSchema>;
type Part = Readonly<{ scopeId: string; runId: string; taskId: string }>;
declare const recorded: unique symbol;
/** What every delivery card is built from. Only `deliveryAskClient` makes one, after the service recorded the question (a job without a permit has nothing to record). */
export type AskedDelivery = Part & Readonly<{ reason: string | null; commandId: string | null; [recorded]: true }>;
export type DeliveryAsk = Readonly<{ state: 'asked'; asked: AskedDelivery }> | Readonly<{ state: 'delivering' | 'delivered' }>;
export type DeliveryAskPort = (part: Part, ask: DeliveryAskCommand['ask']) => Promise<DeliveryAsk>;

/** The service owns the record; this side only knows from the sealed Run whether the job carries a permit at all. Without the record there is no token, so no card. */
export function deliveryAskClient(ports: Readonly<{ carriesPermit(part: Part): Promise<boolean>; interactive(): Promise<void>;
  /** An installation without a work target has no queue, so no permit can deliver there: the record is written here instead. */ direct(part: Part): Promise<void>; call(operation: 'challengeTargetQueue', input: unknown): Promise<unknown> }>): DeliveryAskPort {
  return async ({ scopeId, runId, taskId }, ask) => {
    const asked = (reason: string | null, commandId: string | null): DeliveryAsk => Object.freeze({ state: 'asked', asked: Object.freeze({ scopeId, runId, taskId, reason, commandId }) as AskedDelivery });
    if (!await ports.carriesPermit({ scopeId, runId, taskId })) return asked(null, null);
    await ports.interactive();
    try {
      const answer = deliveryAskAnswerSchema.parse(await ports.call('challengeTargetQueue', deliveryAskSchema.parse({ schemaVersion: 1, scopeId, runId, taskId, ask })));
      return answer.state === 'asked' ? asked(answer.reason, answer.commandId) : answer;
    } catch (cause) {
      if (!isCodedError(cause, 'QUEUE_WORK_TARGET_REQUIRED')) throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED', { cause });
      await ports.direct({ scopeId, runId, taskId }); return asked(null, null);
    }
  };
}

/** What the permit's owner needs from the queue to answer for one part. */
export interface PartQueue {
  /** Whether this ticket is the next one of its target. */
  front(record: TargetQueueRecord): Promise<boolean>;
  reattempt(record: TargetQueueRecord): Promise<QueueReattemptView | undefined>;
  /** Whether the service still has time to prepare a ticket it has not submitted yet. */
  preparing(): boolean;
}
/** One part is either being asked about or being delivered under its permit, never both: the first one in decides, in the one service process that does both. */
export function deliveryParts(leaseMs: number) {
  const waitMs = limits.preparingLeases * leaseMs, busy = new Map<string, Readonly<{ by: 'ask' | 'permit'; done: Promise<void> }>>(), waiting = new Map<string, number>();
  const keyOf = ({ scopeId, runId, taskId }: Part) => JSON.stringify([scopeId, runId, taskId]);
  const hold = async <T>(key: string, by: 'ask' | 'permit', work: () => Promise<T>): Promise<T> => {
    let release!: () => void; busy.set(key, { by, done: new Promise<void>(resolve => { release = resolve; }) });
    try { return await work(); } finally { busy.delete(key); release(); }
  };
  return {
    async deliver<T>(part: Part, work: () => Promise<T>): Promise<T> {
      if (busy.has(keyOf(part))) throw new TargetQueueError('QUEUE_TARGET_BUSY');
      return hold(keyOf(part), 'permit', work);
    },
    async ask(part: Part, work: (preparing: () => boolean) => Promise<DeliveryAskAnswer>): Promise<DeliveryAskAnswer> {
      const key = keyOf(part);
      for (let holder = busy.get(key); holder; holder = busy.get(key)) { if (holder.by === 'permit') return { state: 'delivering' }; await holder.done; }
      let awaited = false;
      const answer = await hold(key, 'ask', () => work(() => { awaited = true; const since = waiting.get(key) ?? Date.now(); waiting.set(key, since); return Date.now() - since < waitMs; }));
      if (!awaited || answer.state !== 'delivering') waiting.delete(key);
      return answer;
    },
  };
}
export type AskPart = (command: DeliveryAskCommand, principal: VerifiedPrincipal, policyRevision: string, queue: PartQueue) => Promise<DeliveryAskAnswer>;
