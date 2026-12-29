import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CodedError, LOCALES, resolveLocale, workTurnNote, workReplayNote, type IntegrityAuthority, type Locale } from '#platform/index.js';
import { proposalCommandId, proposalCommandSeed, chatTurnSteerOutcomeSchema, type AgentToolSpec, type AgentToolCallStatus, type AgentToolDiagnostic, type AgentTurnFinish, type ChatTurnSteerOutcome } from '#domain/index.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type AgentTurnStoreErrorCode = 'AGENT_TURN_IN_PROGRESS' | 'AGENT_TURN_CONFLICT' | 'AGENT_TURN_CORRUPT' | 'AGENT_TURN_INVALID' | 'AGENT_TURN_UNAVAILABLE';
export class AgentTurnStoreError extends CodedError {
  constructor(override readonly code: AgentTurnStoreErrorCode) { super(code); this.name = 'AgentTurnStoreError'; }
}

const workId = z.string().regex(/^propose-work-[a-f0-9]{40}$/u);
export const agentTurnWorkIntentSchema = z.discriminatedUnion('schemaVersion', [
  z.strictObject({ schemaVersion: z.literal(1), commandId: workId, language: z.enum(LOCALES) }),
  z.strictObject({ schemaVersion: z.literal(2), commands: z.array(workId).min(1), language: z.enum(LOCALES) }),
]);
/** The stored shape of a finished turn's steered-line ids (v30): the wire shape, so a replay returns exactly what the first answer said. */
export const agentTurnSteerRecordSchema = chatTurnSteerOutcomeSchema;
/** Largest final answer a finished turn keeps for replay; a larger one is recorded by size only. */
export const AGENT_TURN_ANSWER_MAX_BYTES = 262_144;
/** Replay retains a bounded answer and the appended digest. Tool results are stream-only. */
export interface AgentTurnOutcome {
  readonly finish: AgentTurnFinish;
  readonly note: string | null;
  readonly rounds: number;
  readonly toolCalls: number;
  /** Final assistant answer, or null when there is none or it exceeded AGENT_TURN_ANSWER_MAX_BYTES (see answerBytes). */
  readonly answer: string | null;
  readonly answerBytes: number;
  /** Digest of the canonical JSON of all appended messages, or null when the turn appended nothing. */
  readonly appendedDigest: string | null;
  /** v30 (Astra 2882): the ids of the person's steered lines, joined or returned; absent when none was accepted (earlier rows stay as they were). */
  readonly steer?: ChatTurnSteerOutcome;
}
export interface AgentTurnClaim {
  readonly scopeId: string;
  readonly turnId: string;
  /** Stable principal identity (issuer + subject); a turn id is bound to the principal that started it. */
  readonly principalKey: string;
  /** Canonical digest of the request (messages, tools, model reference) computed by the composition, never by a model. */
  readonly requestDigest: string;
  readonly claimedAtMs: number;
}
/** One settled tool call of a turn: an audit projection (effectful tools will reference their C11 intent here). */
export interface AgentTurnToolCallRecord {
  readonly scopeId: string; readonly turnId: string; readonly round: number; readonly index: number;
  readonly callId: string; readonly tool: string; readonly toolVersion: number; readonly argsDigest: string | null;
  readonly target: string | null; readonly status: AgentToolCallStatus; readonly bytes: number; readonly resultDigest: string; readonly atMs: number;
  /** B4 (optional, additive): where a workspace path failed — step and errno, never a path. Records without it stay valid. */
  readonly diagnostic?: AgentToolDiagnostic;
}

/** A scope/turn claim binds one principal and request. Startup interrupts abandoned turns without resuming. */
export interface AgentTurnStore {
  claim(claim: AgentTurnClaim, reads?: readonly AgentToolSpec[]): Promise<{ readonly status: 'new' } | { readonly status: 'finished'; readonly outcome: AgentTurnOutcome; readonly readOnly?: boolean }>;
  /** Persist before dispatch. A reported refusal asks the store to reconcile and remove only a proven refusal in one transaction. `reason`: the code that ended the caller's own planning call. */
  recordWorkIntent(scopeId: string, turnId: string, commandId: string, language: Locale, disposition?: 'refused',
    integrity?: IntegrityAuthority, reason?: string): Promise<void | 'accepted' | 'unknown' | 'refused'>;
  recordToolCall(record: AgentTurnToolCallRecord): Promise<void>;
  finish(scopeId: string, turnId: string, outcome: AgentTurnOutcome, atMs: number): Promise<void>;
  /** Closes every intact running turn; a damaged row is reported and left as it is, never blocking the others. */
  interruptRunning(atMs: number, language?: Locale): Promise<{ readonly interrupted: number; readonly corrupt: readonly { readonly scopeId: string; readonly turnId: string }[] }>;
}

/** Bounded outcome of a loop result: the final answer when it fits, the appended messages by digest only. */
export function agentTurnOutcome(result: { readonly finish: AgentTurnFinish; readonly note: string | null; readonly rounds: number; readonly toolCalls: number;
  readonly answer: string | null; readonly appendedDigest: string | null; readonly steer?: ChatTurnSteerOutcome }): AgentTurnOutcome {
  const answerBytes = result.answer === null ? 0 : Buffer.byteLength(result.answer, 'utf8'), steer = result.steer;
  return Object.freeze({ finish: result.finish, note: result.note, rounds: result.rounds, toolCalls: result.toolCalls,
    answer: answerBytes <= AGENT_TURN_ANSWER_MAX_BYTES ? result.answer : null, answerBytes, appendedDigest: result.appendedDigest,
    ...(steer && (steer.joined.length || steer.returned.length) ? { steer: { joined: [...steer.joined], returned: [...steer.returned] } } : {}) });
}
export const agentTurnResultDigest = (text: string) => createHash('sha256').update(`agent-tool-result:1\0${text}`).digest('hex');
export function agentTurnInterruptedNote(requested?: string, commandId?: string): string {
  return workTurnNote('restart', commandId, resolveLocale(requested));
}
export const replayMayHaveEffects = (outcome: Pick<AgentTurnOutcome, 'toolCalls' | 'finish' | 'rounds'>) =>
  outcome.toolCalls > 0 || (outcome.finish === 'error' && outcome.rounds === 0);
export function agentTurnReplayNote(outcome: Pick<AgentTurnOutcome, 'note' | 'toolCalls' | 'finish' | 'rounds'>, language?: string, readOnly = false) {
  return workReplayNote(outcome.note, replayMayHaveEffects(outcome), resolveLocale(language), readOnly);
}
export const agentTurnWorkCommand = (scope: string, turn: string, call: string) =>
  proposalCommandId(createHash('sha256').update(proposalCommandSeed(scope, turn, call)).digest('hex'));
export const AGENT_TURN_INTERRUPTED_NOTE = agentTurnInterruptedNote('en');
