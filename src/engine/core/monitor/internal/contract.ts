import { persistedString } from '#platform/index.js';
import { RUN_BLOCKER_CODES, RUN_STATES, type TaskBrief, type ResultBrief } from '#engine/core/runs/index.js';
import type { HandoffReceiptView } from '#engine/core/handoff-observation/index.js';
import type { AcceptanceView, TaskGraphSummary, WorkerEventSummary, WorkerFinalReportResult, TaskNotAcceptedReason } from '#domain/index.js';
import type { ContainerEvidence } from '#engine/core/supervisor/index.js';
import type { WorkerObservation } from '#engine/core/worker-observation/index.js';
import { z } from 'zod';

/** Exact installation/source id; absence retains collection of every configured Next source. */
export const monitorQuerySchema = z.strictObject({ schemaVersion: z.literal(1), install: persistedString(z.string().min(1)).optional() });
export type MonitorQuery = z.infer<typeof monitorQuerySchema>;

/**
 * MONITOR (owner 2026-10-02, Jev 47725dae): the one read-only snapshot a human monitors Deckent from — every observed install
 * (the current project plus configured `next-project` observation sources), its build and service, every Run of every scope with
 * per-task phase/attempt/age, ONE derived blocker per non-terminal Run, workers, approvals waiting for a human and pool capacity.
 * Observe-only: building it never writes, claims, reserves or decides. CLI `--json`, the human text and the fullscreen monitor all
 * render this same value; the blocker is derived once (engine) and never re-derived by a surface.
 */
export type MonitorInstallStatus = 'available' | 'unavailable' | 'denied';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface MonitorBuild { readonly sourceCommit: string | null; readonly sourceTreeSha256: string | null; readonly builtAt: string | null; /** The release, known only for a service of this program's own build; otherwise absent or null. */ readonly release?: string | null }
export interface MonitorService {
  readonly state: 'running' | 'stopped' | 'unknown'; readonly instanceId: string | null; readonly processId: number | null;
  readonly build: MonitorBuild | null;
}
export { RUN_BLOCKER_CODES as MONITOR_BLOCKER_CODES } from '#engine/core/runs/index.js';
export type MonitorBlockerCode = (typeof RUN_BLOCKER_CODES)[number];
export interface MonitorBlocker {
  readonly pool?: import('#engine/core/runs/index.js').PoolWait;
  readonly code: MonitorBlockerCode; readonly taskId: string | null;
  /** Epoch ms since when this condition holds, when the ledger or sidecars prove it; null when unknown (never guessed). */
  readonly sinceMs: number | null;
  /** Short typed detail (e.g. an error code, pool id, approval id); human wording lives in the i18n catalogs. */
  readonly detail: string | null;
  /** Durable park/decision deadline, when this blocker is bounded by one. */
  readonly deadlineMs?: number;
}
/** How an attempt's process closed, from the dispatch terminal record and the Run's observation (never a verdict): null while it runs. */
export type MonitorCloseReason = 'exit-ok' | 'exit-error' | 'signal' | 'interrupted' | 'cancelled';
/** What an accepted Run owes its delivery without any integration/delivery/adoption receipt (see ResultBrief.deliveryOutlook); undefined = not applicable (open or unsuccessful Run). */
export type MonitorDeliveryOutlook = NonNullable<ResultBrief['deliveryOutlook']>;
export interface MonitorAttempt {
  readonly container?: ContainerEvidence;
  readonly attemptId: string; readonly generation: number; readonly launch: string | null; readonly exitCode: number | null;
  readonly startedAtMs: number | null; readonly endedAtMs: number | null;
  /** MONITOR-DATA (optional): what proves `endedAtMs` — `sealed` (the host sealed the worker event log) or `observed` (the host's own exit
   * observation in the attempt's `worker.log` sidecar); null when no end is proven. The ledger records no evaluation time. */
  readonly endedAtSource?: 'sealed' | 'observed' | null;
  /** Live worker phase from the worker-event contract (starting/thinking/reading/editing/running/…), null without events. */
  readonly workerPhase: string | null; readonly heartbeatAgeMs: number | null; readonly provider: string | null;
  /** MONITOR v1.1: exact model the worker ran (sealed model view or pin), first failing line of a failed attempt's recorded output
   * (e.g. a lint-arch violation or the first failing test), and the last worker-reported events (untrusted, bounded). */
  readonly model?: string | null; readonly firstFailure?: string | null;
  readonly recentEvents?: readonly { readonly atMs: number | null; readonly kind: string; readonly summary: string }[];
  /** MONITOR-DATA (optional): why recorded content is absent, e.g. `output-denied` (no attempt read-output decision: nothing was read). */
  readonly diagnostics?: readonly string[];
  /** M2/M3 (optional): close reason of the process; turns and session outcome the sealed worker events report (null without them); and the failed tests of a failed
   * attempt's recorded output (count + first names; read only under the attempt's read-output decision, display evidence only). */
  readonly closeReason?: MonitorCloseReason | null; readonly turns?: number | null; readonly sessionOutcome?: 'success' | 'error' | 'limit' | null;
  readonly failedTests?: NonNullable<ResultBrief['failedTests']>;
}
export interface MonitorTask {
  readonly exitEvidence?: { readonly state: 'waiting' | 'reconciliation-required'; readonly deadline: number };
  readonly billingAxis?: import('#domain/index.js').ModelInvocationBillingAxis | null;
  readonly acceptance?: AcceptanceView;
  readonly waiting?: import('#engine/core/runs/index.js').PoolWait;
  readonly decision?: { readonly reason: 'evaluation-unknown' | 'evaluation-not-ready' | 'needs-input' | 'worker-check-unknown'; readonly question?: string; readonly sinceMs: number; readonly deadlineMs: number };
  readonly deferredExit?: true; readonly unresolvedEffects?: true;
  readonly custodyDisposition?: 'hold-manual' | 'released';
  readonly taskId: string; readonly kind: string; readonly phase: string;
  readonly profile: { readonly id: string; readonly version: number } | null;
  readonly attempts: number; readonly lastAttempt: MonitorAttempt | null;
  readonly evaluation: { readonly verdict: 'accepted' | 'accepted-unverified' | 'rejected' | 'unknown' | 'pending' | null; readonly observedAtMs: number | null; readonly reason?: TaskNotAcceptedReason };
  readonly dependencies: readonly string[]; readonly handoffs?: readonly HandoffReceiptView[];
  /** S6: hits the operator's `execution.secretGate` lists lifted for the last attempt (path, rule, lifting entry; never a value). */
  readonly configExclusions?: { readonly count: number; readonly entries: readonly import('#engine/core/workspaces/index.js').WorkerTreeExclusion[] };
}
export type MonitorRunState = (typeof RUN_STATES)[number];
export interface MonitorRun {
  readonly observation?: import('#engine/core/runs/index.js').RunObservation;
  readonly costReport?: import('#domain/index.js').WorkCostReport;
  readonly authority?: import('#domain/index.js').AuthorityAdmission;
  readonly scopeId: string; readonly runId: string; readonly revision: number; readonly state: MonitorRunState;
  readonly phaseCounts: Readonly<Record<string, number>>; readonly tasks: readonly MonitorTask[];
  readonly blocker: MonitorBlocker | null; readonly cancellationRequested: boolean;
  /** Latest proven activity time of the Run (attempt start/end, evaluation, heartbeat); null when no evidence. */
  readonly lastActivityMs: number | null;
  /** MONITOR-DATA (optional, additive): admission time from the create-run receipt `now` or `run_execution_intents.admitted_at`. */
  readonly createdAtMs?: number | null;
  /** MONITOR v1.1 (optional): a terminal Run's latest proven attempt end (sealed worker log), null when any end is unproven; and its delivery
   * from the ledger's integration → delivery → adoption records (the furthest proven step; `commit` is the delivered/adopted commit). */
  readonly finishedAtMs?: number | null;
  readonly delivery?: ResultBrief['runDelivery'];
  /** Accepted work only, after output authorization and current-attempt matching. */
  readonly deliveryStatus?: import('#engine/core/runs/index.js').RunView['deliveryStatus'];
  /** M2 (optional): the typed delivery outlook of an accepted Run, derived from the task's work input and the dispatch's retained-patch record. */
  readonly deliveryOutlook?: MonitorDeliveryOutlook;
  /** Another task can still await a decision when a missing patch takes precedence in the outlook. */
  readonly deliveryPending?: boolean;
  /** BeUser M-33 (optional, additive; the outlook keeps its value): every retained patch of this awaiting Run was set aside by a person. */
  readonly deliverySetAside?: true;
  /** PARALLEL-S3 (optional, additive): the DAG summary (counts + critical path), the same typed value `run inspect` shows. */
  readonly graphSummary?: TaskGraphSummary;
}
export type MonitorDeliveryState = 'integrating' | 'integrated' | 'delivering' | 'delivered' | 'adopting' | 'adopted' | 'rolling-back' | 'rolled-back';
export interface MonitorApproval {
  /** Read-only status at snapshot.observedAt; absence supports older projections. */
  readonly status?: 'pending' | 'expired' | 'decided' | 'unknown';
  readonly scopeId: string; readonly approvalId: string; readonly subjectKind: string; readonly summary: string;
  readonly requiredAssurance: string | null; readonly createdAtMs: number | null; readonly expiresAtMs: number | null;
}
export interface MonitorPool {
  readonly poolId: string; readonly capacity: number | null; readonly inFlight: number; readonly held: boolean; readonly heldBy: string | null;
  /** MONITOR-DATA (optional, additive): the pool's second limit. `capacity`/`inFlight` are in-flight slots/occupancy (active, evaluating unless released on hold,
   * uncertain); these are execution slots/occupancy (active, uncertain). A reservation needs both, so either can cause `waiting-pool-slot`. */
  readonly executionCapacity?: number | null; readonly executing?: number;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). H1: bounded read-output evidence of this exact worker, never a claim of acceptance. */
export interface MonitorWorkerHuman {
  readonly taskBrief?: TaskBrief; readonly resultBrief?: ResultBrief;
  readonly title: string | null; readonly titleEvidence: 'title' | 'task' | 'acceptance' | 'missing';
  readonly evaluation: MonitorTask['evaluation']['verdict'];
  /** Acceptance reason from the same evaluation owner; patch counts never decide acceptance. */
  readonly evaluationReason?: MonitorTask['evaluation']['reason'];
  readonly transcript: { readonly state: 'sealed' | 'missing' | 'denied' | 'unavailable' | 'unverified'; readonly excerpt: readonly MonitorEventExcerpt[]; readonly truncated: boolean };
  readonly patch: { readonly state: 'recorded' | 'missing' | 'denied' | 'unavailable'; readonly files: readonly string[]; readonly fileCount: number | null; readonly truncated: boolean; readonly baseCommit: string | null };
  /** A missing token event is unknown, even if the summary's running accumulator is zero. */
  readonly tokenUsageRecorded?: boolean;
  readonly finalReport: WorkerFinalReportResult | null;
  readonly startedAtMs: number | null; readonly endedAtMs: number | null;
  readonly endedAtSource: 'sealed' | 'observed' | null;
}
interface MonitorEventExcerpt { readonly kind: string; readonly summary: string }
export interface MonitorWorker extends WorkerObservation { readonly human?: MonitorWorkerHuman }
export type MonitorWorkerContent = Pick<MonitorWorkerHuman, 'transcript' | 'patch' | 'finalReport' | 'tokenUsageRecorded'> & {
  readonly preflight?: ResultBrief['preflight'];
  readonly usage?: WorkerEventSummary; readonly usageEvidence?: 'sealed' | 'unavailable';
};
export interface MonitorInstall {
  /** `current` for the project the command runs in, else the observation source id. */
  readonly id: string; readonly path: string; readonly status: MonitorInstallStatus; readonly scopeIds: readonly string[];
  readonly service: MonitorService | null; readonly ledgerVersion: number | null;
  readonly runs: readonly MonitorRun[]; readonly workers: readonly MonitorWorker[];
  readonly approvals: readonly MonitorApproval[]; readonly pools: readonly MonitorPool[];
  /** M-VIS (additive): pools of this install the viewer may not `pool inspect` — a count only; no id, capacity, occupancy or holder. Absent = 0. */
  readonly hiddenPools?: number;
  /** Typed codes for what could not be read (never thrown to the surface); rendered as a visible warning. MONITOR v1.1 convention
   * (additive): a code starting with `info:` is informational (a bound, a cap, an older ledger, ledger-only facts) and not a problem;
   * every other code is a problem. Worker observations use the same prefix in their own diagnostics (e.g. `info:ledger-only`). */
  readonly diagnostics: readonly string[];
  /** MONITOR v1.1 map: what feeds what in this install — config layers, execution registry, model catalog, policy, memory. */
  readonly map?: MonitorMap | null;
  /** f4 (additive): Brain planning commands waiting for a subscription quota reset, before any Run exists — only of scopes the viewer may read
   * (the same scope decision as Runs), oldest first. Absent: none, or not read. */
  readonly brainWaits?: readonly import('#domain/index.js').BrainQuotaWaitRecord[];
}
export interface MonitorMap {
  /** Config layers in precedence order with the top-level sections each one actually sets (no values: secrets never appear). */
  readonly config: readonly { readonly layer: 'default' | 'global' | 'project' | 'environment'; readonly path: string | null; readonly sections: readonly string[] }[];
  readonly registry: { readonly profiles: readonly { readonly id: string; readonly version: number; readonly adapter: string }[];
    readonly kinds: readonly { readonly kind: string; readonly profile: string }[] };
  readonly models: readonly { readonly channelId: string; readonly modelId: string; readonly active: boolean; readonly scopeId?: string;
    readonly reference?: import('#domain/index.js').ModelReference;
    readonly availability?: import('#engine/core/model-invocation/index.js').ModelInvocability;
    readonly vendorId?: string | null; readonly billing?: 'subscription' | 'per-token' | 'self-hosted' | null }[];
  readonly policy: { readonly grants: number; readonly byResourceKind: Readonly<Record<string, number>>; readonly separationOfDuties: number;
    readonly permissionModes: readonly { readonly principal: string; readonly mode: string }[] } | null;
  /** Next has no memory subsystem yet: always `{ available: false }` until the MEMORY card lands — shown honestly, never invented. */
  readonly memory: { readonly available: boolean };
  /** S6R-6 (additive): lost-worker recovery — the protected Nervous and recovery modes and the owner's standing continuation grant. Absent: not read. */
  readonly recovery?: import('#engine/core/recovery/index.js').RecoveryModeState;
  /** alpha.56 G4 (additive): the rollout counts over the installation's scopes (blind: counts only). Absent: recovery off, or not read. */
  readonly recoveryRollout?: MonitorRecoveryRollout;
}
/** Measured rules ready / measured rules, model decisions a person reviewed and agreed with, decisions waiting for a person; `complete` false at a scan bound. */
export type MonitorRecoveryRollout = Readonly<{ rulesMet: number; rules: number; decided: number; agreements: number; waiting: number; complete: boolean }>;
export interface MonitorSnapshot {
  readonly schemaVersion: 1; readonly observedAt: number; readonly installs: readonly MonitorInstall[]; readonly control: 'observe-only';
  /** Collection targets attempted, in order (including denied/unavailable targets); no unlisted source is collected.
   * Additive v1 field: this is an access-boundary report, not proof of a successful ledger read or scope admission. */
  readonly sourcesRead: readonly string[];
}
