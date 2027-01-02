import type { HandoffStartRecord } from '#engine/core/handoff-observation/index.js';
import type { ContainerEvidence } from '#engine/core/supervisor/index.js';
import type { AttemptIdentity, RunSnapshot, WorkerModelView } from '#domain/index.js';
import type { ResultBrief } from '#engine/core/runs/index.js';
import type { MonitorMap, MonitorWorkerContent } from './contract.js';
import type { RuntimeServiceDescriptor } from '#engine/core/runtime/index.js';
import type { WorkerObservation } from '#engine/core/worker-observation/index.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * MONITOR-DATA read model: what a read-only ledger reader proves about one installation. Every time field is epoch ms copied from a
 * durable ledger record (never sampled, never guessed); null when the record carries none or the ledger version predates it.
 */
export interface MonitorLedgerDispatch {
  readonly launch: 'pending' | 'granted' | 'prevented-before-launch';
  /** `dispatches.record.grant.grantedAt`: the launch grant (linearization point), not proof that the process started. */
  readonly grantedAtMs: number | null;
  readonly terminal: { readonly container?: ContainerEvidence; readonly exitCode: number | null; readonly signal: string | null; readonly interrupted: boolean | null; readonly failureCode?: string; readonly interruptCause?: string | null } | null;
  readonly exitEvidenceWait?: { readonly since: number; readonly deadline: number };
  readonly outputRecorded: boolean;
  /** `dispatches.record.patch` exists: the patch was prepared and retained (metadata only, no content read). Absent on older readers. */
  readonly patchRecorded?: boolean;
}
export interface MonitorLedgerAttempt {
  readonly secretRefusal?: ResultBrief['secretRefusal'];
  readonly delivery?: import('#engine/core/runs/index.js').RunObservation['attempts'][number]['delivery'];
  readonly signal?: { readonly receivedAt: number | null; readonly freshness: 'fresh' | 'stale' | 'future' | 'unknown' };
  readonly content?: MonitorWorkerContent;
  readonly attemptId: string; readonly generation: number; readonly handoffStart?: HandoffStartRecord | null;
  /** S6: the attempt's config exclusions (`execution.secretGate` lifted hits), journalled before its launch. */
  readonly treeExclusions?: import('#engine/core/workspaces/index.js').WorkerTreeExclusionRecord | null;
  /** The Run binding's last projected observation. */
  readonly observedKind: RunSnapshot['bindings'][number]['observedKind']; readonly observedRevision: number | null;
  readonly dispatch: MonitorLedgerDispatch | null;
  /** A `task_evaluation_observations` row exists for (attempt, observed revision): an evaluation was committed (HOLD keeps `evaluating`). */
  readonly evaluationObserved: boolean;
  /** `reserve-run-tasks` receipt `now` that bound this attempt. */
  readonly reservedAtMs: number | null;
  /** `worker_event_logs.record.sealedAt`: the host sealed the worker events at attempt end (native workers only). */
  readonly sealedAtMs: number | null;
  /** MONITOR v1.1 (optional): provider from the evaluation's model record, the frozen profile pin or the dispatch profile adapter; model view from
   * the evaluation record or the pin; first failing line of a failed attempt's recorded output; last worker-reported events (untrusted). */
  readonly provider?: string | null; readonly model?: WorkerModelView | null; readonly firstFailure?: string | null;
  /** M3: the failed tests of a failed attempt's recorded output (count + first names), read under the same read-output gate as `firstFailure`. */
  readonly failedTests?: NonNullable<ResultBrief['failedTests']>;
  readonly recentEvents?: readonly MonitorEvent[]; readonly diagnostics?: readonly string[];
  /** Host-observed process exit (`worker.log` `exited` event, host clock) of an attempt without a sealed log. */
  readonly observedEndAtMs?: number | null;
}
export interface MonitorEvent { readonly atMs: number | null; readonly kind: string; readonly summary: string }
export interface MonitorLedgerRun {
  /** A queue-owned check, including a ticket generation predating the Run marker. */
  readonly queueVerificationFor?: string;
  /** Omit the entire optional observation if the bound set cannot be inspected in full. */
  readonly observationUnavailable?: true;
  readonly previousAttempts?: readonly MonitorLedgerAttempt[];
  readonly workerWaits?: readonly { taskId: string; stopped: boolean; loginCommand?: string | undefined }[];
  readonly quotaHolds?: readonly import('#engine/core/runs/index.js').TaskQuotaHold[];
  readonly costComparison?: { readonly registry: unknown; readonly policy: import('#domain/index.js').CostRecommendationPolicy };
  readonly costMetrics?: readonly import('#domain/index.js').DeckentMetrics[];
  readonly capacity?: { readonly executionSlots: number; readonly inFlightSlots: number };
  readonly evaluations?: readonly Readonly<{ identity: { taskId: string }; workspaceChange?: { changedFiles: number } | undefined }>[];
  readonly snapshot: RunSnapshot; readonly poolId: string | null;
  /** Automatic progression intent (`run_execution_intents`, v25+); null when the ledger predates the table. */
  readonly admitted: boolean | null;
  /** `create-run` receipt `now`, else `run_execution_intents.admitted_at`. */
  readonly createdAtMs: number | null;
  readonly attempts: readonly MonitorLedgerAttempt[];
  /** A shown past Attempt's (`previousBindings`) not-verified transcript, read after its read-output decision; bound to its full identity. */
  readonly previousTranscripts?: readonly Readonly<{ identity: AttemptIdentity; transcript: MonitorWorkerContent['transcript'] }>[];
  readonly delivery?: import('#engine/core/runs/index.js').ResultBrief['runDelivery'];
  /** Internal producer custody, stripped before public projection; malformed/missing identity grants no output access. */
  readonly deliveryReceipts?: readonly Readonly<{ identity: AttemptIdentity | null; superseded?: true; receipt: NonNullable<ResultBrief['runDelivery']> }>[];
  /** False when the output-derived Run outlook lacks authority for every bound producer. */
  readonly deliveryOutputPermitted?: boolean;
}
export interface MonitorLedgerApproval {
  readonly status?: 'pending' | 'expired' | 'decided';
  readonly scopeId: string; readonly approvalId: string; readonly subjectKind: string; readonly runId: string | null; readonly taskId: string | null;
  readonly summary: string; readonly createdAtMs: number; readonly expiresAtMs: number;
}
export interface MonitorLedgerPool {
  readonly poolId: string; readonly executionSlots: number; readonly inFlightSlots: number; readonly execution: number; readonly inFlight: number;
  /** `execution_pool_holds` (v44); null = never held. `changedBy` is the hold actor's subject. */
  readonly capacity?: { readonly executionSlots: number; readonly inFlightSlots: number };
  readonly hold: { readonly state: 'held' | 'open'; readonly changedAtMs: number; readonly changedBy: string } | null;
}
export interface MonitorLedgerReading {
  readonly ledgerVersion: number; readonly scopeIds: readonly string[]; readonly runs: readonly MonitorLedgerRun[];
  readonly approvals: readonly MonitorLedgerApproval[]; readonly pools: readonly MonitorLedgerPool[];
  /** Typed codes for skipped/corrupt records or version-gated tables (never thrown). */
  readonly diagnostics: readonly string[];
  /** MONITOR v1.1 (optional): what feeds what in the install (config layers, registry, model catalog, policy summary, memory). */
  readonly map?: MonitorMap | null;
}
/** M-VIS (PB-POOL-VIS): ids only — which scopes (Runs, current approvals) and pools a ledger names. Reading it loads no Run, occupancy or holder. */
export interface MonitorLedgerIndex { readonly ledgerVersion: number; readonly scopeIds: readonly string[]; readonly poolIds: readonly string[] }
/** What the scoped ledger read may load: Runs, receipts and approvals of `scopeIds`; pool rows and occupancy of `poolIds`. */
export interface MonitorReadScope { readonly scopeIds: readonly string[]; readonly poolIds: readonly string[] }
/** One observed installation: `current` or a configured `next-project` observation source. */
export interface MonitorTarget { readonly id: string; readonly path: string }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface MonitorScopeObservation {
  /** The scope `inspect` decision of the target's own policy; only admitted scopes contribute Runs, approvals and workers. */
  readonly access: 'admitted' | 'denied' | 'unavailable';
  /** The refusal's typed code (e.g. `POLICY_DENIED`); shown only to a viewer holding the scope-diagnostics grant (MON-NAMES). */
  readonly reason?: string;
  readonly workers: readonly WorkerObservation[]; readonly workerStatus: string; readonly truncated: boolean;
  /** The approval list decision (`approval inspect` over the scope); absent or false withholds approval summary text. */
  readonly approvals?: boolean;
}
/** Ports the composition binds to adapters. Every method may reject; the application turns rejections into diagnostics. */
export interface MonitorPorts {
  /** M-VIS: the ledger's scope and pool ids, read before any admission decision; nothing scoped is loaded here. */
  indexLedger(target: MonitorTarget): Promise<MonitorLedgerIndex>;
  /** Recorded output and worker events are read only for attempts the adapter's read-output gate admits. Reads only `scope`
   * (admitted scopes, visible pools); the application still filters the answer, so a broader adapter answer never widens the view. */
  readLedger(target: MonitorTarget, scope: MonitorReadScope): Promise<MonitorLedgerReading>;
  /** M-VIS: the viewer's `pool inspect` decision for one pool over `scopeIds` (admitted scopes); true only on an allow. A rejection hides the pool. */
  observePool(target: MonitorTarget, poolId: string, scopeIds: readonly string[]): Promise<boolean>;
  /** For /status, defer live observations until the admitted page identifies the attempts. Skip service, map and worker content. */
  readStatusWorkers?(target: MonitorTarget, runs: readonly MonitorLedgerRun[]): Promise<readonly WorkerObservation[]>;
  /** Hydrate only shown workers, after admitted scopes and the finished-worker limit. Must use the captured ledger snapshot and read-output gate.
   * `failures` (PRE-34): failed tasks' attempts whose first failing line is read even beyond the shown workers (no other content). */
  readShown?(target: MonitorTarget, identities: readonly AttemptIdentity[], failures?: readonly AttemptIdentity[]): Promise<MonitorLedgerReading>;
  /** Rejects with a coded error; `LOCAL_RUNTIME_UNAVAILABLE` means no service is listening. */
  describeService(target: MonitorTarget): Promise<RuntimeServiceDescriptor>;
  observeScope(target: MonitorTarget, scopeId: string): Promise<MonitorScopeObservation>;
  /** MON-NAMES: the viewer's installation-wide `monitor inspect-scope-diagnostics` decision (`scopeIds`: the ledger's scopes, admitted first);
   * true only on an allow. Absent, false or a rejection keep refused and failed scopes as counts. */
  observeScopeDiagnostics?(target: MonitorTarget, scopeIds: readonly string[]): Promise<boolean>;
  /** WORKER-AUTO-REFRESH: the install's worker image refresh status (updating / current / failed with a typed reason); absent port or `unknown` adds nothing. */
  /** Whether the answering service started with the restart-apply configuration this target has now; absent: not reported. */
  readConfigFreshness?(target: MonitorTarget, descriptor: RuntimeServiceDescriptor): Promise<'current' | 'stale' | 'unknown'>;
  /** The release a service of this build runs; null when that build is not this program's own. */
  releaseOf?(build: NonNullable<RuntimeServiceDescriptor['build']>): string | null;
  readImageRefresh?(target: MonitorTarget): Promise<Readonly<{ status: 'updating' | 'current' | 'failed' | 'unknown'; reason: string | null; imageVersion: string | null }>>;
  /** f4: the install's active Brain quota waits (host state, before any Run exists); the application shows only those of scopes the viewer
   * may read, as it does Runs. Absent: not read. `truncated`: more were stored than the store's bound reads. */
  readBrainWaits?(target: MonitorTarget): Promise<Readonly<{ records: readonly import('#domain/index.js').BrainQuotaWaitRecord[]; truncated: boolean }>>;
  /** BeUser M-33: a scope's set-aside results (the person's `delivery-dismissed` records, latest wins); the delivery outlook leaves them out. Absent: not read. */
  readDismissed?(target: MonitorTarget, scopeId: string, limit: number): Promise<readonly Readonly<{ runId: string; taskId: string }>[]>;
  now(): number;
}
