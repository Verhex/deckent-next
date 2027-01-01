import type { ConfigLoadOptions } from '#platform/index.js';

/** One member of the signed first package; `waits-*`: it comes with the package but takes no work yet. */
export type PackageMember = Readonly<{ kind: 'agent' | 'skill'; id: string; version: number; /** i18n key */ purposeKey: string; workClasses: readonly string[];
  availability: 'ready' | 'waits-reviewer-step' | 'waits-walker-step' }>;
/** `unavailable`: this build carries no real publisher key. `conflicts`: `agent/<id>`, `skill/<id>`, `package/<id>@<version>`, `signer/<key id>` or `work-class/<id>`. */
export type FirstPackageState = Readonly<{ schemaVersion: 1; scopeId: string;
  state: 'unavailable' | 'invalid' | 'untrusted' | 'ready' | 'installed' | 'conflict' | 'revoked';
  package: null | Readonly<{ id: string; version: string; digest: string; publisher: Readonly<{ name: string; keyId: string }> }>;
  members: readonly PackageMember[]; conflicts: readonly string[]; previewDigest: string | null }>;
type PackageChange = Readonly<{ scopeId: string; commandId: string; previewDigest: string }>;
/** The product's own first package: `inspect` reads; `trust` and `install` are a person's card and refuse a preview that no longer holds. */
export interface AgentPackagePort {
  inspect(root: string, scopeId: string, options: ConfigLoadOptions): Promise<FirstPackageState>;
  trust(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<FirstPackageState>;
  install(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<FirstPackageState>;
}

/** What keeping scorecards in shadow needs and has, from one read. `previewDigest` binds a card to exactly this state. */
export type ScorecardState = Readonly<{ schemaVersion: 1; scopeId: string;
  /** `blocked`: a person must settle something first; `service-pending`: saved, the running service still works with the earlier settings;
   * `service-stopped`: saved, applied at its next start; `waiting-first-result`: on, nothing recorded yet. */
  status: 'needed' | 'blocked' | 'service-pending' | 'service-stopped' | 'waiting-first-result' | 'recording';
  signer: Readonly<{ principal: Readonly<{ issuer: string; subject: string }>; state: 'none' | 'active' | 'revoked' | 'file-missing' | 'log-broken'; keyId: string | null }>;
  mode: 'off' | 'shadow' | 'on';
  permission: Readonly<{ enrol: boolean; mode: 'allow' | 'require-approval' | 'deny' }>;
  /** Every scope the setting reaches; `signing`: its own key is ready. `hiddenScopes`: how many more this person may not read. */
  scopes: readonly Readonly<{ scopeId: string; signing: boolean }>[]; hiddenScopes: number;
  service: Readonly<{ state: 'ready' | 'stopped' | 'managed' | 'other-build' | 'image-build' | 'unknown'; current: boolean; command: string | null }>;
  previewDigest: string }>;
/** `changed`: the shown state no longer holds, a new card is needed. `failure`: the effect that failed after the ones in `did` were kept. */
export type ScorecardResult = Readonly<{ outcome: 'applied' | 'changed' | 'approval-pending' | 'failed'; did: Readonly<{ key: boolean; mode: boolean; restart: boolean }>;
  approvalId?: string; failure?: unknown; state: ScorecardState }>;
export interface ScorecardPort {
  inspect(root: string, scopeId: string, options: ConfigLoadOptions): Promise<ScorecardState>;
  apply(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<ScorecardResult>;
}
/** Whether `deckent agents setup` can install the package here now; a failed read says no (a hint is never worth an error). */
export const firstAgentsInstallable = async (port: Pick<AgentPackagePort, 'inspect'> | undefined, root: string, scopeId: string, options: ConfigLoadOptions): Promise<boolean> =>
  ['untrusted', 'ready'].includes((await port?.inspect(root, scopeId, options).catch(() => null))?.state ?? '');
