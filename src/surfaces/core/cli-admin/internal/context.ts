import type { ConfigLoadOptions, ServiceManagerUnit } from '#platform/index.js';
import type { AuditListQuery, AuditListView } from '#domain/index.js';
import type { ServiceShutdownAdmissionResult, ShutdownCommand, ToolchainCurrencyReport } from '#engine/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import type { TerminalLaunchContext } from '#surfaces/core/cli-terminal/index.js';
import type { DoctorCheckFacts } from '#surfaces/core/doctor/index.js';
import type { AuditCandidateHandler, AuditRebaselineHandler, AuditVerifyHandler } from './audit.js';
import type { BackupHandler, BackupSetsHandler } from './backup.js';
import type { CodingAllowanceHandler, CodingDependenciesHandler, CodingProfilePreparationHandler, CodingTemplateHandler, ProduceCodingDependenciesHandler } from './coding.js';
import type { OperationEffectHandler, OperationInspectHandler } from './operation.js';
import type { PoolCapacityApplyHandler, PoolCapacityInspectHandler, PoolHoldApplyHandler, PoolHoldInspectHandler, QuotaReleaseHandler } from './pool.js';
import type { AdminPathsHandler, RuntimeServiceDescribeHandler, RuntimeServiceShutdownHandler, RuntimeServiceStartHandler } from './runtime.js';
import type { SecretDeleteHandler, SecretNamesHandler, SecretSetHandler, SecretStoreInspectHandler } from './secret.js';
import type { SecretTargetHandler, ProjectSecretHandler, SecretGrantHandler, SecretHandoverHandler, SecretInventoryHandler } from './secret-project.js';
import type { SecretStoreSwitchHandler, SecretStoresHandler } from './secret-store.js';
import type { ToolchainUpdateHandler } from './toolchains.js';
import type { WorkerInstructionStatusHandler, WorkerInstructionTrustHandler } from './worker-instructions.js';

/** The host operations the administration commands use (pool, backup, secret, audit, runtime, toolchains, operation, coding);
 * the CLI's full command context satisfies it. */
export interface AdminCommandContext extends CliBaseContext, Pick<TerminalLaunchContext, 'decideApproval' | 'restartRuntimeService' | 'runningImageBuild' | 'configChoiceSources' | 'prepareMainSecret' | 'loadInstallationIdentity' | 'inspectModelActivation' | 'inspectModelCatalog'> {
  verifyAudit?: AuditVerifyHandler;
  /** BeUser S-04: one verified page of a scope's audit log (`deckent audit list`). */
  listAudit?: (root: string, query: AuditListQuery, options: ConfigLoadOptions) => Promise<AuditListView>;
  showAuditCandidate?: AuditCandidateHandler;
  rebaselineAudit?: AuditRebaselineHandler;
  executeBackup?: BackupHandler;
  /** S4B-4 §6.6: after a restore, how many memory purges the journal holds that the restored ledger lacks (re-applied before work starts). */
  countMemoryPurgesPending?: (root: string, options: ConfigLoadOptions) => Promise<number>;
  // C-ADMIN: the default recovery folder's sets, read without the passphrase (`deckent backup`, the verify/restore picker).
  inspectBackupSets?: BackupSetsHandler;
  // C-ADMIN: the real runtime socket, MCP definition files and secret-store files (`deckent paths`, `deckent runtime`).
  inspectAdminPaths?: AdminPathsHandler;
  executeOperation?: OperationEffectHandler;
  compensateOperation?: OperationEffectHandler;
  inspectOperation?: OperationInspectHandler;
  declareOperation?: import('./operation-declare.js').OperationDeclareHandler; inspectApproval?: (input: unknown) => Promise<unknown>;
  inspectToolchainCurrency?: (root: string, options: ConfigLoadOptions) => Promise<ToolchainCurrencyReport>;
  /** `inspected`: the instance this command checked; another one answering is not stopped. */ stopRuntimeService?: (root: string, options: ConfigLoadOptions, reason?: string, inspected?: string) => Promise<{ readonly command: ShutdownCommand; readonly result: ServiceShutdownAdmissionResult }>;
  updateToolchains?: ToolchainUpdateHandler;
  prepareCodingProfile?: CodingProfilePreparationHandler;
  approveVerificationInput?: import('#surfaces/core/cli-human/index.js').VerificationInputHandler;
  configureCodingTemplate?: CodingTemplateHandler;
  changeCodingAllowance?: CodingAllowanceHandler;
  inspectCodingDependencies?: CodingDependenciesHandler;
  produceCodingDependencies?: ProduceCodingDependenciesHandler;
  hasInstalledSubscriptionWorkerCli?: (env: NodeJS.ProcessEnv, signal?: AbortSignal) => Promise<boolean | undefined>;
  /** R8b/R8c: the worker CLI id a subscription connection's protocol family runs (native agent registry), or null. */
  workerCliOf?: (protocolFamily: string) => string | null;
  inspectWorkerReadiness?: (root: string, scopeId: string, options: ConfigLoadOptions, targetKind: string) => Promise<import('#domain/index.js').WorkerReadiness | null>;
  /** What the turned-on job delivery permit reaches here (null = off): doctor and `config set`. Read only. */
  inspectPermitCoverage?: (root: string, options: ConfigLoadOptions) => Promise<import('#engine/index.js').PermitCoverage | null>;
  inspectWorkerKinds?: (root: string, options: ConfigLoadOptions) => Promise<readonly import('#engine/index.js').WorkerKindAvailability[]>;
  readHeadlessLogins?: (profiles: unknown, scopeId: string, options?: ConfigLoadOptions) => Promise<NonNullable<DoctorCheckFacts['headlessLogins']>>;
  // alpha.53 F1: `coding instructions status|trust|revoke` — the worker instruction file a Run snapshots, trusted only at a person's terminal.
  inspectWorkerInstructions?: WorkerInstructionStatusHandler;
  changeWorkerInstructionTrust?: WorkerInstructionTrustHandler;
  // SECRET-K1 (owner S1): the active secret backend and its state; doctor-only, never a hard failure of doctor. `secret list` names only.
  inspectSecretStore?: SecretStoreInspectHandler;
  listSecretNames?: SecretNamesHandler;
  // SECRET-WRITE: `secret set|delete` through the runtime service (the socket peer is the principal; the `secret` policy cell decides).
  setSecret?: SecretSetHandler;
  /** Refuses before the value prompt when nothing could store the key now. */
  admitSecretSet?(root: string, scopeId: string, name: string, options: ConfigLoadOptions): Promise<void>;
  deleteSecret?: SecretDeleteHandler;
  // PRE-8 v2: the one secret inventory; grants, project-vault changes and the handover in this process at the person's terminal.
  inspectSecretInventory?: SecretInventoryHandler;
  inspectSecretTarget?: SecretTargetHandler;
  changeSecretGrant?: SecretGrantHandler;
  setProjectSecret?: ProjectSecretHandler;
  handOverSecrets?: SecretHandoverHandler;
  // SECRET-STORE-SWITCH (v24): the stores for the picker and the governed switch through the runtime service (`secret`/`switch`).
  listSecretStores?: SecretStoresHandler;
  switchSecretStore?: SecretStoreSwitchHandler;
  // K5 typed pool hold: `pool hold|resume|status` (local application, no runtime service needed).
  applyPoolCapacity?: PoolCapacityApplyHandler;
  inspectPoolCapacity?: PoolCapacityInspectHandler;
  releaseQuota?: QuotaReleaseHandler;
  applyPoolHold?: PoolHoldApplyHandler;
  inspectPoolHold?: PoolHoldInspectHandler;
  startRuntimeService?: RuntimeServiceStartHandler;
  describeRuntimeService?: RuntimeServiceDescribeHandler;
  /** Refuses when the running service writes to another global folder; asked before a store is picked or a deletion confirmed. */
  checkGlobalFolder?: (root: string, options: ConfigLoadOptions) => Promise<void>;
  shutdownRuntimeService?: RuntimeServiceShutdownHandler;
  /** The manager unit whose main process the service is (systemd), or null (BeUser alpha.56.1: describe names it; shutdown defers to it). */
  runtimeServiceManager?: (pid: number | undefined) => Promise<ServiceManagerUnit | null>;
}
