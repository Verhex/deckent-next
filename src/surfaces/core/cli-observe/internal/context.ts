import type { RunCommandContext } from '#surfaces/core/cli-run/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import type { ModelCatalogInspection, ModelInvocationDeliveryFinding, ModelRoleInspection, ModelRoleQuery, RecoveryModeState } from '#engine/index.js';
import type { ModelCatalogQuery } from '#domain/index.js';
import type { ProviderSpendAccountInspectionHandler } from '#surfaces/core/cli-models/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import type { DoctorCheckFacts, ExecutionEnvironmentDoctorView, InstallationBindingReport, InstallationStartabilityView, RecoveryFilesDoctorView, ShellRealmDoctorView } from '#surfaces/core/doctor/index.js';
import type { AdminCommandContext } from '#surfaces/core/cli-admin/index.js';
import type { ApprovalCommandContext } from '#surfaces/core/cli-approval/index.js';

/** The host operations the kernel commands (doctor, paths, policy vocabulary) use; the CLI's full command context satisfies it. */
export interface KernelCommandContext extends CliBaseContext, Pick<RunCommandContext, 'inspectRun' | 'inspectSurfaceRunIds'>, Pick<AdminCommandContext, 'verifyAudit' | 'inspectToolchainCurrency' | 'inspectSecretStore' | 'inspectSecretInventory' | 'describeRuntimeService'
  | 'inspectPoolCapacity' | 'inspectPoolHold' | 'listSecretNames' | 'updateToolchains' | 'inspectAdminPaths' | 'inspectPermitCoverage' | 'inspectWorkerKinds' | 'inspectWorkerReadiness' | 'readHeadlessLogins'>, Pick<ApprovalCommandContext, 'inspectPolicyAdministration' | 'listApprovals'> {
  inspectExecutionPermission?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<NonNullable<DoctorCheckFacts['executionPermission']> | null>;
  inspectLegacyProjectInstructions?: (root: string) => Promise<boolean>;
  /** F-R1: the chat plan doctor reads for its chat tool row (the terminal's own reader). */
  describeTerminalChatPlan?: import('#surfaces/core/cli-terminal/index.js').TerminalChatPlanHandler;
  inspectCodingRepository?: (root: string, options: ConfigLoadOptions) => Promise<ExecutionEnvironmentDoctorView>;
  inspectModelBinding?: import('#surfaces/core/cli-models/index.js').ModelCommandContext['inspectModelBinding'];
  inspectProviderSpendAccount?: ProviderSpendAccountInspectionHandler;
  /** BeUser D-05: the read-only monitor snapshot (ledger, no service), read by doctor for Runs parked after repeated failures. */
  inspectMonitor?: import('#surfaces/core/monitor/index.js').MonitorHandler;
  /** BeUser S-11: the same `mcp list` read (no start) for doctor's outbound inventory; names, transport, URL and realm only. */
  runMcpCommand?: (root: string, request: { readonly verb: 'list'; readonly health: false }, options: ConfigLoadOptions, ask: () => Promise<null>) => Promise<unknown>;
  // C-DOCTOR: the same read-only catalog listing as `deckent models list` (model retirement rows); read-soft, never a runtime-service view.
  inspectCatalogMonitor?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<readonly string[]>;
  inspectModelCatalog?: (root: string, query: ModelCatalogQuery, options: ConfigLoadOptions) => Promise<ModelCatalogInspection>;
  // M2: the same read view as `deckent models roles` (catalog models with no tier/role row: "new model: role pending"); read-soft.
  inspectNativePlugins?: (root: string, scopeId: string, limits: { pageSize: number; maxRecords: number }, options: ConfigLoadOptions) => Promise<NonNullable<DoctorCheckFacts['nativePlugins']>>;
  /** Source-only v3/lineage inventory; read-only folder observations, never reconciliation. */
  inspectAttachmentFolders?: (root: string, options: ConfigLoadOptions) => Promise<NonNullable<DoctorCheckFacts['attachmentFolders']> | null>;
  inspectModelRoles?: (root: string, query: ModelRoleQuery, options: ConfigLoadOptions) => Promise<ModelRoleInspection>;
  /** S3-3 doctor line: the scope's subscription Brain logins from the profiles section and their last preflight records (read-soft, no spawn). */
  inspectSiwcConnections?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<readonly import('#domain/index.js').SubscriptionConnectionInspection[]>;
  inspectInstallationStartability?: (root: string, options: ConfigLoadOptions) => Promise<InstallationStartabilityView>;
  inspectOwnerBaseline?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<{ readonly status: string; readonly missing: number; readonly digest: string }>;
  inspectPolicyTemplate?: (root: string, options: ConfigLoadOptions) => Promise<{ readonly id: string; readonly version: number } | null>;
  /** Setup's read of a first-run policy a governed edit re-revisioned (U4E full-auto); `null` reads as hand-built. */
  inspectAnchoredPolicyTemplate?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<'current' | 'upgradable' | null>;
  // Doctor-only, read-soft, network-free (SESSION-RESULT-LIMIT-2026-09-28): [] when unwired or nothing is unfit.
  assessModelInvocationDelivery?: (root: string, options: ConfigLoadOptions) => Promise<readonly ModelInvocationDeliveryFinding[]>;
  // S1 D4: files an interrupted backup restore left behind; doctor-only, read-soft (null when unwired or unreadable).
  inspectRecoveryFiles?: (root: string, options: ConfigLoadOptions) => Promise<RecoveryFilesDoctorView>;
  /** S6R-6: the protected Nervous/recovery modes and the owner's standing continuation grant in a scope (doctor's recovery row). */
  inspectRecoveryMode?: (root: string, input: { schemaVersion: 1; scopeId: string }, options: ConfigLoadOptions) => Promise<RecoveryModeState>;
  /** alpha.56 G4: the scope's recovery rollout view (read-only; blind counts). */
  inspectRecoveryRollout?: (root: string, input: { schemaVersion: 1; scopeId: string }, options: ConfigLoadOptions) => Promise<import('#domain/index.js').RecoveryRolloutView>;
  // REALM-NOTICE: the shell realm a call here gets and every sandbox provider passed over (read-only measurement); doctor-only.
  inspectShellRealm?: (root: string, options: ConfigLoadOptions) => Promise<ShellRealmDoctorView>;
  // WORKER-AUTO-REFRESH: the worker image refresh status (updating / current / failed with a typed reason); doctor-only, local file read, null when unwired or never run.
  inspectToolchainRefresh?: (root: string, options: ConfigLoadOptions) => Promise<{ readonly status: string; readonly reason: string | null; readonly imageVersion: string | null } | null>;
  /** Owner 114: the toolchain pins whose kind runs its image (the refresh's own view); doctor `--toolchains` only, read-soft. */
  inspectToolchainImagePins?: (root: string, options: ConfigLoadOptions) => Promise<readonly Readonly<{ provider: string; cliVersion: string }>[]>;
  // Doctor-only, read-soft: whether the installation identity can be bound to this machine (relocation/copy detection); null when unwired or unreadable.
  inspectInstallationBinding?: (root: string, options: ConfigLoadOptions) => Promise<InstallationBindingReport | null>;
  // PRE-34: the execution environment (Docker) as `deckent init` detects and decides it; doctor-only, read-only, bounded by the detection deadline.
  inspectExecutionEnvironment?: (env: NodeJS.ProcessEnv) => Promise<ExecutionEnvironmentDoctorView>;
  /** BR1 1c: whether this Docker's daemon has the image (read-only `image inspect`, never a pull or a container). */
  inspectWorkerImage?: (input: Readonly<{ executable: string; imageId: string; timeoutMs?: number; outputBytes?: number }>) => Promise<'present' | 'missing' | 'unknown'>;
}
