import type { SetupPlan, SetupStage, SetupObservation, RunIntentRecord, RunPlanningResult, SetupPermissionPreview } from '#engine/index.js';
import type { Locale } from '#platform/index.js';
/** The folder's kind and its visible top-level names (bounded by the observer); first-task facts are derived from them by registry data. */
export type FolderFacts = Readonly<{ kind: 'coding' | 'documents' | 'empty' | 'unknown'; entries: readonly string[] }>;
export type FirstTaskIntent = Readonly<{ commandId: string; scopeId: string; folder: string; intent: string; /** `chat`: the text as typed, never a slash command; `command`: a slash line setup hands on (its window opens); absent: a `/do` plan. */ destination?: 'chat' | 'command'; pending?: RunIntentRecord }>;
type OnboardingConfigBasis = Readonly<{ projectDigest: string | null; globalDigest: string }>;
type OnboardingCommitPreview = Readonly<{ state: 'has-commits' }> | Readonly<{ state: 'staged' }> | Readonly<{ state: 'offered'; identity: boolean; sign: boolean; hooks: 'not-run';
  total: number; selected: number; flagged: number; rows: readonly Readonly<{ path: string; bytes: number; flag: string | null }>[]; more: number; digest: string }>;
export type OnboardingSnapshot = Readonly<{ configBasis: OnboardingConfigBasis; plan: SetupPlan; observation: SetupObservation; answers: Readonly<Record<string, unknown>>;
  deferred: readonly string[]; modelUsable: boolean; /** K3: the host's run-here answer (`localRunOffer`); false: no promise of a local run (absent: a fixture without the host). */ localRun?: boolean; folder: string; folderFacts: FolderFacts; scopeId: string;
  hosts: readonly Readonly<{ id: string; cli: string; login: string }>[];
  admittedProviders?: readonly string[];
  /** R3a: the scope's subscription worker connections and their observed custody limits. */
  connections?: readonly Readonly<{ id: string; provider: string; governedUse?: 'outside-installation'; channelId?: string }>[];
  budget: Readonly<{ needed: boolean; presetUsd: number; presetsUsd: readonly number[]; currentUsd: number | null; reason?: string }>;
  permissions: Readonly<{ state: SetupPermissionPreview['state'] | 'unavailable'; reason: string; digest?: string; mode?: string; profile?: string; principal?: string;
    selectedProfile?: SetupPermissionPreview['selectedProfile']; profiles?: SetupPermissionPreview['profiles'] }>;
  ready?: Readonly<{ provider: string | null; connection?: string | null; imageId: string | null; fallbackBefore: string | null; fallbackAfter: string | null }>;
  pending: readonly RunIntentRecord[];
  rights?: Readonly<{ state: 'needed' | 'current' | 'unavailable'; digest?: string; rules: number }>;
  /** Walk A4: this project is attached to another project's installation (opened through "Open a session in this folder?"); no init window ran. */
  attached?: boolean;
  /** Acceptance walk A3 (E12): the AI execution permission, previewed on the same route doctor names (`policy upgrade --only ai-execution`). */
  execution?: Readonly<{ state: 'needed' | 'current' | 'unavailable'; digest?: string; actors: readonly string[]; scopes: readonly string[]; changes: readonly string[]; command: string }> }>; // BeUser ZEY-02/D-04: the founder card, previewed
export interface OnboardingPort {
  /** `signal` (alpha.60 B): the opening's observation ends when the terminal closes; an aborted observe yields no outcome. */
  observe(answers: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<OnboardingSnapshot>;
  assertPerson(): Promise<void>;
  /** Walk A5 #10: the worker instruction file workers would read when it is in the folder but not committed where they read it (null: none). */
  uncommittedInstructions?(): Promise<string | null>;
  defer(stageId: string, planDigest: string): Promise<void>;
  /** R18: forgets this person's deferrals of steps that are no longer open (settled elsewhere); absent → only the notice skips them. */
  settle?(stageIds: readonly string[]): Promise<void>;
  apply(stage: SetupStage, basis: OnboardingConfigBasis): Promise<Readonly<{ status: string; code?: string; initialRegistryDigest?: string; workerActivation?: import('#platform/index.js').WorkerActivationOutcome }>>;
  previewConsent(provider: string): Promise<Readonly<{ digest: string; providers: readonly string[]; sources: readonly string[]; proxy: string | null;
    baseRef: string; recipeDigest: string; sizeGigabytes: number | null; referenceMs?: number | null; buildTimeoutMs: number; previousMs?: number | null; images?: readonly Readonly<{ imageId: string; tag: string; ready: boolean }>[] }>>;
  consent(provider: string, digest: string, imageId?: string): Promise<void>;
  budget(usd: number): Promise<void>;
  /** The existing person-only founder card (owner baseline, MCP-delegable family) applied at the previewed digest; absent → the step is not offered. */
  rights?(digest: string): Promise<Readonly<{ status: string }>>;
  /** Applies the previewed AI execution permission (the expected revision), after the person check. */
  execution?(digest: string): Promise<Readonly<{ status: string }>>;
  /** U5 alone owns this operation; an absent carrier is unavailable, never an implicit grant. */
  previewPermissions?(profile?: Readonly<{ id: string; version: number }>): Promise<SetupPermissionPreview>;
  permissions?(digest: string, profile?: Readonly<{ id: string; version: number }>): Promise<void>;
  previewProfile?(stage: SetupStage): Promise<Readonly<{ digest: string; expect: string | null; profile: string; provider: string; image: string; kind: string }>>;
  previewFirstCommit?(message: string, include?: readonly string[]): Promise<OnboardingCommitPreview>;
  firstCommit?(input: Readonly<{ message: string; digest: string; include?: readonly string[] }>, signal?: AbortSignal): Promise<Readonly<{ status: string }>>;
  firstCommitRecovery?(): Promise<Readonly<{ state: 'none' | 'settled' | 'prepared' }> | Readonly<{ state: 'pending'; paths: readonly string[]; pathsFile: string;
    locked: boolean; overlap: readonly string[]; command: string | null }>>;
  reconcile(intent: RunIntentRecord): Promise<RunIntentRecord>;
  start(intent: RunIntentRecord, signal?: AbortSignal): Promise<RunPlanningResult>;
  cancel(intent: RunIntentRecord): Promise<void>;
}
export type OnboardingStep = Readonly<{ id: string; stages: readonly SetupStage[]; kind: 'stage' | 'work' | 'ready' | 'budget' | 'permissions' | 'rights' | 'execution' | 'first-task' | 'parked'; pending?: RunIntentRecord }>;
export type OnboardingPresentation = Readonly<{ schemaVersion: 1; steps: readonly OnboardingStep[]; completed: number; total: number; snapshot: OnboardingSnapshot }>;
export type OnboardingUi = Readonly<{ locale: Locale; provider(): Promise<void>; instructions(): Promise<void>;
  foreground(stage: SetupStage): Promise<Readonly<{ status: string; code?: string; initialRegistryDigest?: string }>>;
  verifyInput?(digest: string): Promise<void>;
  /** Walk B6 F4: a card's one result line, said in the workline when the cards end (absent: printed under the card). */
  said?: (line: string) => void;
  /** Walk A6 6 (E-4): with exactly one connection whose models can chat, its first chat row in /model's own order, offered (never applied by itself);
   * `use` saves it as the person's default through /model's governed writer and gives the one result line. Null: nothing to offer. */
  chatOffer?: () => Promise<Readonly<{ model: string; use(): Promise<Readonly<{ used: boolean; text: string }>> }> | null>;
  /** The settled opening snapshot when the session closes without showing a step (nothing answered or applied): reusable instead of observing again. */
  observed?(snapshot: OnboardingSnapshot): void }>;
/** A narrowed /setup: only the worker steps (owner option A card), only the model card (a message sent without a model), or (owner 251) the one
 * step chosen on the finished-setup screen; `add` opens the work card straight at its "add another coding CLI" choice. */
export type OnboardingFocus = 'workers' | 'model' | Readonly<{ step: string; add?: boolean }>;
