import { CodedError } from '#platform/index.js';
import { persistedInteger, identitySchema, attemptIdentitySchema, type AttemptIdentity, type WorkerActivityPhase, type WorkerEventSummary, type WorkerModelView } from '#domain/index.js';
import { z } from 'zod';
import { artifactReceiptSchema } from '#capabilities/index.js';
import type { DispatchTerminal } from '#engine/core/dispatch/index.js';
export const workerObservationQuerySchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema,
  source: identitySchema.optional(), after: identitySchema.nullable().prefault(null), limit: persistedInteger().positive().optional(),
  /** MONITOR-DATA opt-in: only attempts without a ledger terminal get Docker/sidecar inspection; finished ones carry ledger facts only. */
  open: z.boolean().optional() });
export type WorkerObservationQuery = z.input<typeof workerObservationQuerySchema>;
export interface ObservationLimits { readonly maxFileBytes: number; readonly maxEntries: number; readonly staleMs: number }
export type WorkerProcessState = 'running' | 'paused' | 'created' | 'exited' | 'missing' | 'unknown' | 'present-unverified' | 'absent-unverified' | 'denied';
export interface WorkerActivity {
  readonly schemaVersion: 1; readonly identity: AttemptIdentity; readonly backend: 'docker' | 'native-cli-worker';
  readonly provider: string; readonly workspace: string; readonly observedAt: number;
  readonly process: WorkerProcessState; readonly handle: string | null;
  readonly terminal: DispatchTerminal | null; readonly outputRecorded: boolean;
  readonly refusalAuditLoss?: 'refusal-audit-loss';
}
export interface WorkerSidecars {
  readonly provider: string;
  readonly heartbeat: { readonly state: string; readonly ageMs: number | null; readonly freshness: 'fresh' | 'stale' | 'future' | 'unknown'; readonly phase: string };
  readonly log: { readonly state: string; readonly byteLength: number; readonly truncated: boolean; readonly sampledLines: number; readonly diagnostics: readonly string[]; readonly events: readonly { readonly sequence: number; readonly observedAt: number; readonly process: string; readonly exitCode: number | null }[] };
  readonly result: { readonly state: string; readonly exitCode: number | null; readonly reportedAssessment: string | null };
  readonly pid: number | null;
  /** From the host heartbeat or result for an exact Attempt. */
  readonly refusalAuditLoss?: WorkerActivity['refusalAuditLoss'];
  /** From worker-reported events (untrusted): what the worker is doing now and its usage so far; null without events. */
  readonly activity: (WorkerActivityPhase & { readonly receivedAt: number | null }) | null; readonly usage: WorkerEventSummary | null; readonly eventsTruncated: boolean;
}
export type WorkerUsageEvidence = 'sealed' | 'live' | 'none' | 'invalid' | 'unavailable';
export const workerStopReasonSchema = z.enum(['read-call-unanswered', 'item-error', 'inactivity', 'deadline', 'cancelled', 'seal-refused', 'unknown']);
/** Only host evidence. An explicit interruption wins a race with a failure except the read watchdog's own inactivity stop. */
export function deriveWorkerStopReason(code?: string | null, cause?: string | null, cancelled = false): z.infer<typeof workerStopReasonSchema> {
  if (cancelled || cause === 'cancel') return 'cancelled';
  if (cause === 'deadline') return 'deadline';
  if (code === 'NATIVE_WORKER_READ_CALL_UNANSWERED') return 'read-call-unanswered';
  if (code === 'NATIVE_WORKER_ITEM_ERROR') return 'item-error';
  if (code === 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED' || code === 'NATIVE_WORKER_PLUGIN_UNEXPECTED') return 'seal-refused';
  return cause === 'inactivity' ? 'inactivity' : 'unknown';
}
export interface WorkerObservation {
  readonly stopReason?: ReturnType<typeof deriveWorkerStopReason>;
  readonly resources?: import('#engine/core/resource-observation/index.js').ResourceView;
  readonly taskId: string; readonly identity: AttemptIdentity | null; readonly authority: 'next-ledger' | 'legacy-activity';
  readonly provider: string; readonly workspace: string | null; readonly process: WorkerProcessState;
  readonly handle: string | null; readonly terminal: DispatchTerminal | null;
  readonly outputRecorded: boolean; readonly patchRecorded: boolean; readonly files: WorkerSidecars | null;
  /** EXEC-RELEASE: observed after a retained patch: the container and the attempt directory (with its live sidecars) are gone. */
  readonly custody?: 'released';
  /** alpha.56: the container id the Attempt's own dispatch record names (Docker `create`; null: none recorded) — the ledger's, never a monitor sample. */
  readonly dispatch?: Readonly<{ containerId: string | null }>;
  readonly diagnostics: readonly string[];
  /** Pinned worker tasks (WORKER-CURRENCY-2): requested → init → usage → verdict; `pending` until the host seals the log. */
  readonly model?: WorkerModelView | null;
  /** Sealed wins; live is allowed only without a sealed log. Rejected/unreadable evidence keeps its status even without usage. */
  readonly usage?: WorkerEventSummary; readonly usageEvidence?: WorkerUsageEvidence;
}
/** PRE-34: a worker with a recorded end (terminal result) or released custody has finished, whatever its last usage summary says. */
export const workerFinished = (worker: Pick<WorkerObservation, 'terminal' | 'custody'>): boolean => !!worker.terminal || worker.custody === 'released';
/** Only a verified process is active; a retained end or released custody is history. */
export type WorkerKind = 'active' | 'finished' | 'lost' | 'unknown';
const PROCESS_KIND: Readonly<Record<WorkerProcessState, WorkerKind>> = { running: 'active', paused: 'active', created: 'active', exited: 'finished',
  missing: 'lost', 'absent-unverified': 'lost', unknown: 'unknown', 'present-unverified': 'unknown', denied: 'unknown' };
export function workerKind(worker: Pick<WorkerObservation, 'terminal' | 'custody' | 'process'>): WorkerKind {
  return workerFinished(worker) ? 'finished' : PROCESS_KIND[worker.process];
}
/** Shared selection for monitor and workers: rejected sealed evidence never admits the sidecar usage fallback. */
export function resolveWorkerUsage(worker: Pick<WorkerObservation, 'usage' | 'usageEvidence' | 'files'>): WorkerEventSummary | null {
  if (worker.usageEvidence === 'invalid' || worker.usageEvidence === 'unavailable') return null;
  if (worker.usageEvidence === 'sealed') return worker.usage ?? null;
  return worker.usage ?? worker.files?.usage ?? null;
}
export interface WorkerObservationSource {
  readonly loginLocksUnavailable?: true; readonly serialLogin?: true; readonly loginTerminationUnconfirmed?: true; readonly loginCommands?: readonly string[];
  readonly loginStopped?: true;
  readonly id: string; readonly path: string; readonly kind: string; readonly status: 'available' | 'unavailable' | 'denied' | 'not-sampled';
  readonly workers: readonly WorkerObservation[]; readonly nextAfter: string | null; readonly truncated: boolean;
}
export interface WorkerObservationReport {
  readonly schemaVersion: 1; readonly observedAt: number; readonly scopeId: string;
  readonly sources: readonly WorkerObservationSource[]; readonly control: 'observe-only';
}
export class WorkerObservationError extends CodedError {
  constructor(override readonly code: 'WORKER_OBSERVATION_INVALID' | 'WORKER_OBSERVATION_UNAVAILABLE') { super(code); this.name = 'WorkerObservationError'; }
}
const stamp = () => persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
/** Sealed worker-reported events of one attempt: the redacted event log artifact; the summary is always recomputed from it. */
const sealedWorkerEventLogSchema = z.strictObject({ schemaVersion: z.literal(1), identity: attemptIdentitySchema, events: artifactReceiptSchema,
  eventCount: stamp(), sealedAt: stamp(),
  /** 'partial' when the live worker.events projection could not be confirmed complete (a write or the file close failed, or the sink never opened). */
  projection: z.enum(['complete', 'partial']).optional() }).readonly();
/** The close owner's record that this Attempt's log could not be verified. Not a sealed log (no events receipt): every sealed-log
 * reader treats it as absent; the store keeps the first row of either shape, so it never replaces a sealed log nor is replaced by one. */
const unverifiedWorkerEventLogSchema = z.strictObject({ schemaVersion: z.literal(1), identity: attemptIdentitySchema, sealedAt: stamp(), outcome: z.literal('unverified') }).readonly();
export const workerEventLogSchema = z.union([sealedWorkerEventLogSchema, unverifiedWorkerEventLogSchema]);
export type WorkerEventLog = z.infer<typeof workerEventLogSchema>;
export type SealedWorkerEventLog = z.infer<typeof sealedWorkerEventLogSchema>;
/** The sealed shape only: null for no row and for the failure row. */
export const sealedWorkerEventLog = (log: WorkerEventLog | null): SealedWorkerEventLog | null => log && 'events' in log ? log : null;
export interface WorkerEventLogStore {
  saveWorkerEventLog(record: WorkerEventLog): Promise<WorkerEventLog>;
  loadWorkerEventLog(scopeId: string, attemptId: string): Promise<WorkerEventLog | null>;
}
