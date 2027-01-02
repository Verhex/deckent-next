import type { ConfigLoadOptions, Locale } from '#platform/index.js';
import type { ModelCatalogQuery } from '#domain/index.js';
import type { CodingTemplateResult, IdentityProfileListing, InitialRegistryRequest, InstallationPoolResult, ModelCatalogInspection, ProjectInstructionPort, SetupObservation, SetupStage,
  SetupStageRegistry } from '#engine/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import type { CliCardIo, InstallationRegistrationDetail, UnprovenGlobalFolder } from '#surfaces/core/cli-human/index.js';
import type { PoolCapacityInspectHandler } from '#surfaces/core/cli-admin/index.js';
import type { FirstJobFacts } from '#surfaces/core/doctor/index.js';

/** What applying one stage did. `not-wired`: this build has no apply owner for the stage yet (I-S3 wires each operation to its existing
 * owner); nothing was written. `declined`: the person said no on the owner's card. A surface never reports a stage as done from an apply
 * result, only from the next observation. */
export type SetupApplyResult = Readonly<{ stage: string; operation: string; status: 'not-wired' | 'applied' | 'refused' | 'declined';
  initialRegistryDigest?: string; code?: string; reason?: 'governed-policy-advanced'; secretStore?: SetupSecretStoreDetail; registration?: InstallationRegistrationDetail; resumed?: true;
  /** A bound work kind whose worker activation did not complete: its state, pending approval and continuing command, for the person (never stored). */
  workerActivation?: import('#platform/index.js').WorkerActivationOutcome }>;
/** U1 S1 (additive): what the fresh installation's secret store default did, on the policy stage's result (store ids, a typed code and the refused
 * directory only; never a name or value). `not-set` keeps the stage `applied`: the installation stands, the default was refused. */
export type SetupSecretStoreDetail = Readonly<{ status: 'set' | 'kept' | 'platform' | 'not-set'; backend: string | null; code?: string; path?: string; reason?: 'global-folder' }>;
/** `scopeId`: the folder stage's answer, else the configured scope. `foreground`: the person's terminal is free (no window holds it), so an
 * owner that takes the terminal itself (a card, a picker, sudo's own prompt) may run; without it such a stage is refused, never half-run. */
export type SetupApplyOptions = ConfigLoadOptions & Readonly<{ scopeId?: string; foreground?: boolean; language?: string }>;
/** One stage's operation through its existing owner, after that owner's own preview (I-S3). */
export type SetupApplyHandler = (root: string, stage: SetupStage, options: SetupApplyOptions) => Promise<SetupApplyResult>;
/** `person`: a person on a real terminal answers this plan (the window); only then may a family offer a host install (I-D2). */
export type SetupObserveOptions = ConfigLoadOptions & Readonly<{ person?: boolean; language?: string; answers?: Readonly<Record<string, unknown>> }>;
/** Read-only observation and the stage registry for one root (I-S2/I-S3 detection). */
export type SetupObserveHandler = (root: string, options: SetupObserveOptions) => Promise<Readonly<{ observation: SetupObservation; registry: SetupStageRegistry;
  /** I-S7: what the first job still needs after setup (configuration and pool ledger reads only); the `work` family's facts. */
  firstJob?: FirstJobFacts;
  /** Walk B7 F5: the doctor check ids the final check counted (beside the observation; the plan and its digest do not carry them). */
  checkItems?: readonly string[] }>>;

/** The shell realm doctor reports (structural: only the fields setup reads). */
type SetupShellRealmView = Readonly<{ selected: string | null; rejected: readonly Readonly<{ restricted: boolean }>[];
  selfTest?: Readonly<{ status: 'ok' | 'failed' | 'not-run' }> }>;

/**
 * `deckent init` (bare) gets the CLI context. `observeSetup` and `applySetupStage` are the I-S3 seam: until they are wired, observation
 * reads only the existing read-only handlers below, and every apply answers `not-wired`.
 */
export interface SetupCommandContext extends CliBaseContext {
  /** Existing governed upgrade, exposed on setup's host context; preview reads, apply uses its witnessed writer. */
  upgradePolicyTemplate?: (root: string, scopeId: string, input: { readonly mode: 'preview' | 'apply' | 'rollback'; readonly expect?: string; readonly reason: string; readonly only?: 'ai-proposals' | 'ai-execution' }, options: { readonly env: NodeJS.ProcessEnv }) => Promise<Readonly<{
    status: string; revision: string; summary: string | null; missing: readonly string[]; reason: string | null; conflicts?: readonly string[];
    executionHistory?: 'never' | 'withdrawn' | 'unknown'; executionScopes?: readonly string[]; held?: readonly string[];
    rules?: readonly { readonly id: string; readonly principals?: 'all' | readonly { readonly issuer: string; readonly subject: string }[] }[];
    executionContext?: readonly unknown[]; covered?: readonly { readonly ruleId: string; readonly heldBy: string }[];
  }>>;

  /** Wizard-only preview; composition supplies the verified first-publication root, never the request. */
  previewSetupExecutionPermission?: (root: string, scopeId: string, options: { readonly env: NodeJS.ProcessEnv }) => ReturnType<NonNullable<SetupCommandContext['upgradePolicyTemplate']>>;
  /** The signed first agents: init ends with their one-line hint while they can be installed. */
  agentPackage?: Pick<import('#surfaces/core/cli-agents/index.js').AgentPackagePort, 'inspect' | 'rights'>;
  inspectRestoredInstallation?: (root: string, options: ConfigLoadOptions) => Promise<boolean>;
  observeSetup?: SetupObserveHandler;
  applySetupStage?: SetupApplyHandler;
  resumeInstallationFinalSteps?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<SetupApplyResult | undefined>;
  inspectSetupRegistration?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<InstallationRegistrationDetail | undefined>;
  inspectSetupGlobalFolder?: (root: string, options: ConfigLoadOptions & Readonly<{ language: Locale }>) => Promise<UnprovenGlobalFolder | undefined>;
  inspectPolicyTemplate?: (root: string, options: ConfigLoadOptions) => Promise<{ readonly id: string; readonly version: number } | null>;
  /** A first-run policy whose revision a governed edit rewrote (U4E full-auto): its anchor keeps it installed; `null` reads as hand-built. */
  inspectAnchoredPolicyTemplate?: (root: string, scopeId: string, options: ConfigLoadOptions) => Promise<'current' | 'upgradable' | null>;
  inspectShellRealm?: (root: string, options: ConfigLoadOptions) => Promise<SetupShellRealmView>;
  listIdentityProfiles?: (packages: readonly unknown[]) => IdentityProfileListing;
  openProjectInstructions?: (root: string, options: ConfigLoadOptions) => Promise<ProjectInstructionPort>;
  /** Set instead of reading them while the first setup's global folder is unconfirmed: the next command, or `''`. */
  projectInstructionsHeld?: string;
  /** I-D2 (composition/core/setup): the person's foreground Docker install; `present|printed|declined|succeeded|failed|uncertain`. */
  installExecutionEnvironment?: (root: string, scopeId: string, io: CliCardIo) => Promise<string>;
  /** BR1 1b: `init registry`'s and `init pool`'s owners (the CLI host's), run only as foreground stages after the window's Apply and a card. */
  personWitness?: { attest(): Promise<boolean> };
  approveVerificationInput?: import('#surfaces/core/cli-human/index.js').VerificationInputHandler;
  initializeNativeCodingRegistry?: (root: string, input: InitialRegistryRequest, options: ConfigLoadOptions) => Promise<CodingTemplateResult & { readonly workerActivation?: import('#platform/index.js').WorkerActivationOutcome }>;
  installConfiguredExecutionPool?: (root: string, scopeId: string, apply: boolean) => Promise<InstallationPoolResult>;
  /** BR1 (composition/core/setup): the person's worker image, built after a card or adopted (`imageId`); `present|declined|built|adopted`. */
  prepareWorkerImage?: (root: string, io: CliCardIo, request?: Readonly<{ imageId?: string }>) => Promise<string>;
  /** The first-run policy upgrade (`init policy --upgrade`): preview (`apply: false`) gives `expect`; the apply needs the terminal witness. */
  upgradePolicyTemplateInstallation?: (root: string, scopeId: string, apply: boolean, expect?: string, person?: { readonly issuer: string; readonly subject: string }, options?: ConfigLoadOptions, baselineOnly?: boolean) => Promise<Readonly<{ status: string; expect?: string | null;
    rules?: readonly unknown[] }>>;
  inspectModelCatalog?: (root: string, query: ModelCatalogQuery, options: ConfigLoadOptions) => Promise<ModelCatalogInspection>;
  describeTerminalChatPlan?: (root: string, options: ConfigLoadOptions, scopeId?: string) => Promise<Readonly<{ status: string; reference: Readonly<{ providerId: string; modelId: string }> | null; governedUse?: 'outside-installation' }>>;
  /** The pool ledger read doctor uses (`deckent pool status`); read-only. */
  inspectPoolCapacity?: PoolCapacityInspectHandler;
  configChoiceSources?: (root: string, options: ConfigLoadOptions) => { list(source: 'scopes', keyPath: string): Promise<readonly { readonly value: unknown }[]> };
}

/** The default apply port until I-S3: it records nothing anywhere and answers `not-wired` for every stage. */
export const notWiredApply: SetupApplyHandler = async (_root, stage) => Object.freeze({ stage: stage.id, operation: stage.operation?.id ?? '-', status: 'not-wired' });
