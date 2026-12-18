import { CodedError } from '#platform/index.js';
import { workerApprovalExpirySchema } from '#domain/index.js';
import { z } from 'zod';
import { containerEvidenceSchema } from './container.js';
import type { CollectedOutputFile } from './output-files.js';
import { persistedInteger, persistedString, attemptIdentitySchema, sameAttemptIdentity, identitySchema, processExitCauseShape, isValidExitCause, type AttemptResourceReceipt } from '#domain/index.js';

export const sandboxRequestSchema = z.strictObject({
  protocolVersion: z.literal(1), identity: attemptIdentitySchema,
  workspace: persistedString(z.string().min(1)), argv: z.array(z.string()).min(1).readonly(),
}).readonly();
export type SandboxRequest = z.infer<typeof sandboxRequestSchema>;
const startedAtSchema = persistedString(z.string().min(1).max(40)).refine(value => Number.isFinite(Date.parse(value)) && !value.startsWith('0001-'));
/** A worker's retained incarnation: a container (Docker), or (246a, decision 238) the native realm's launcher process with its kernel start-time
 * identity, recorded at spawn, so a later termination proof never takes a reused pid for the worker. */
export const workerIncarnationSchema = z.union([
  z.strictObject({ kind: z.literal('container'), id: z.string().regex(/^[a-f0-9]{64}$/), startedAt: startedAtSchema }).readonly(),
  z.strictObject({ kind: z.literal('process'), pid: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), startedAt: startedAtSchema }).readonly()]);
const supervisorResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exited'), ...processExitCauseShape }),
  z.strictObject({ kind: z.literal('unknown'), reasonCode: identitySchema }),
]).superRefine((result, context) => {
  if (result.kind === 'exited' && !isValidExitCause(result)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'ATTEMPT_EXIT_CAUSE_INVALID' });
  }
});
export const sandboxObservationSchema = z.strictObject({ handle: identitySchema, result: supervisorResultSchema, worker: workerIncarnationSchema.optional(), container: containerEvidenceSchema.optional() }).readonly();
export const sandboxOutputSchema = z.strictObject({ stdout: z.string(), stderr: z.string(), completeness: z.literal('partial') }).readonly();
// Host-classified worker failures, never parsed from the worker's output.
export const workerFailureCodeSchema = z.enum(['NATIVE_WORKER_READ_CALL_UNANSWERED', 'NATIVE_WORKER_ITEM_ERROR']);
export const sandboxResultSchema = z.strictObject({ handle: identitySchema, result: supervisorResultSchema, worker: workerIncarnationSchema.optional(), container: containerEvidenceSchema.optional(),
  workerApprovalExpiry: workerApprovalExpirySchema.optional(), failureCode: workerFailureCodeSchema.optional(),
  outputCompleteness: z.enum(['complete', 'partial', 'unavailable']), stdout: z.string(), stderr: z.string(), interrupted: z.boolean(),
  interruptCause: z.enum(['deadline', 'inactivity', 'cancel']).optional(),
}).readonly();
export type SandboxResult = z.infer<typeof sandboxResultSchema>;
/** R3 (Astra 2642 F1): the one mapping of the FIRST stop the supervisor saw (its own deadline, or the execute signal with its reason) to
 * the recorded cause. Supervisors call it where they decide to stop, before any cleanup, so a later abort can never relabel the stop. */
export function sandboxInterruptCause(stop: 'deadline' | 'signal', reason?: unknown): NonNullable<SandboxResult['interruptCause']> {
  return stop === 'deadline' ? 'deadline' : reason === 'inactivity' ? 'inactivity' : 'cancel';
}
/** S6R-1: launch progress the application makes durable. `created` receives the container's immutable id once it exists and its mounts are
 * checked, before anything starts; when it throws, the supervisor starts nothing (the created container stays as evidence). */
export interface SupervisorLaunchHooks { created?(containerId: string): Promise<void>;
  /** 246a: a native worker's realm launcher right after spawn; durable before the worker can end without a result. */
  spawned?(worker: Extract<z.infer<typeof workerIncarnationSchema>, { kind: 'process' }>): Promise<void> }
export type SupervisorTermination = Readonly<{ worker: import('#domain/index.js').WorkerIncarnation } & ({ kind: 'worker-absent' } | { kind: 'supervisor-exit'; result: import('#domain/index.js').ProcessExitCause })>;
export interface ExecutionSupervisor {
  /** Optional host metrics for this terminal worker incarnation. Outside the worker command/reply protocol. */
  readResourceReceipt?(request: SandboxRequest): Promise<Readonly<{ worker: Extract<z.infer<typeof workerIncarnationSchema>, { kind: 'process' }>; receipt: AttemptResourceReceipt }> | null>;
  /** Exact retained incarnation lookup; missing names/PIDs cannot certify termination. */
  observeTermination?(request: SandboxRequest, worker: import('#domain/index.js').WorkerIncarnation): Promise<SupervisorTermination | null>;
  /** S6R-3: absence of the exact container id `create` returned (no incarnation retained); null while that container exists. */
  observeCreatedAbsence?(request: SandboxRequest, containerId: string): Promise<Readonly<{ kind: 'created-container-absent'; containerId: string }> | null>;
  /** S6R-4 (lead on s6r3 Q3): removes the never-started container of a lost dispatch by the exact id `create` returned, only while it is `created`
   * under this request; `not-created` when it ever started (a stop, never a removal, ends that), `absent` when it is gone. */
  removeCreatedContainer?(request: SandboxRequest, containerId: string): Promise<'removed' | 'absent' | 'not-created'>;
  /** Optional local data port; only stopped workers, never a launch or acceptance operation. */
  collectOutputFiles?(request: SandboxRequest): Promise<readonly CollectedOutputFile[]>;
  cancel(request: SandboxRequest): Promise<Pick<SandboxResult, 'handle' | 'result' | 'container' | 'worker'>>;
  recoverOutput(request: SandboxRequest): Promise<Readonly<{ stdout: string; stderr: string; completeness: 'partial' }>>;
  /** Read-only daemon evidence; never creates, starts, kills or releases a process. */
  observe(request: SandboxRequest): Promise<Pick<SandboxResult, 'handle' | 'result' | 'container' | 'worker'>>;
  execute(request: SandboxRequest, signal?: AbortSignal, hooks?: SupervisorLaunchHooks): Promise<SandboxResult>;
  /** Release only after the application durably records terminal evidence. Absent = already released; a removal whose absence is not
   * observed afterwards is `SUPERVISOR_RELEASE_UNCONFIRMED` (retryable), never success. `removed`/`absent` tell an executed removal from
   * an already absent container; an adapter that cannot tell returns nothing. */
  release(request: SandboxRequest): Promise<'removed' | 'absent' | void>;
}
export class SupervisorError extends CodedError {
  constructor(override readonly code: 'SUPERVISOR_REQUEST_INVALID' | 'SUPERVISOR_WORKSPACE_INVALID' | 'SUPERVISOR_IDENTITY_CONFLICT'
    | 'SUPERVISOR_PROFILE_INVALID' | 'SUPERVISOR_PROFILE_ORIGIN_MISMATCH'
    | 'SUPERVISOR_OPTIONS_INVALID' | 'SUPERVISOR_ISOLATION_MISMATCH' | 'SUPERVISOR_CANCELLED' | 'SUPERVISOR_CONTROL_FAILED' | 'SUPERVISOR_NOT_TERMINAL' | 'SUPERVISOR_RELEASE_UNCONFIRMED') {
    super(code); this.name = 'SupervisorError';
  }
}

export function sameSandboxRequest(a: SandboxRequest, b: SandboxRequest): boolean {
  return a.protocolVersion === b.protocolVersion && sameAttemptIdentity(a.identity, b.identity) && a.workspace === b.workspace
    && a.argv.length === b.argv.length && a.argv.every((value, index) => value === b.argv[index]);
}
