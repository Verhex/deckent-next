import type { ClaudeRateLimit } from '#capabilities/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';
import { type HeadlessEgress, type ModelInvocationDeltaSink, type ModelInvocationNativeResult, type ModelInvocationProfile, type ModelInvocationRejectionReason, type NativeCallObservation } from '#domain/index.js';
import type { HeadlessRejectionBody, NativeCliHeadlessDefinition } from './contract.js';
import type { HeadlessEntry } from './env.js';
import type { HeadlessPreflight } from './preflight.js';

/** What `prepare` sealed for one call (the port's token). */
export type Prepared = Readonly<{ profile: ModelInvocationProfile; definition: NativeCliHeadlessDefinition; entry: HeadlessEntry; model: string; system: string; user: string;
  effortArgs: readonly string[]; onPaidUsage?: (limit: ClaudeRateLimit, signal?: AbortSignal) => Promise<void>; paidExtraUsage?: 'continue' | 'stop-at-limit' }>;
export type Refusal = Readonly<{ reason: ModelInvocationRejectionReason; status: number | null; body: HeadlessRejectionBody }>;
export const reject = (reason: ModelInvocationRejectionReason, body: Omit<Extract<HeadlessRejectionBody, { schemaVersion: 1 }>, 'schemaVersion'>, status: number | null = null) =>
  Object.freeze({ reason, status, body: { schemaVersion: 1 as const, ...body } });
/**
 * One call's event-stream reading (selected by the registry's `eventStream`): `line` returns the first refusal (the process is stopped), `end` the
 * settled outcome once the CLI exited — a typed refusal, the governed response, or null (the outcome is unknown and thrown).
 */
export type HeadlessTurn = Readonly<{ line(raw: string, signal?: AbortSignal): Refusal | null | Promise<Refusal | null>;
  end(exit: Readonly<{ exited: boolean; exitCode: number | null }>, egress: HeadlessEgress): Readonly<{ refusal: Refusal }> | Readonly<{ response: Exclude<ModelInvocationNativeResult, { kind: 'rejected' }> }> | null; observation?(): NativeCallObservation | null }>;
export type HeadlessTurnFactory = (prepared: Prepared, preflight: HeadlessPreflight, runDir: string, onDelta?: ModelInvocationDeltaSink, knownSecrets?: KnownSecretSnapshot) => HeadlessTurn;
export { emitDelta, reportedCounters } from '#capabilities/index.js';
