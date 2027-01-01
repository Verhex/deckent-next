import type { ConfigLoadOptions } from '#platform/index.js';
import type { FirstPackageState, ScorecardResult, ScorecardState } from '#engine/index.js';
export type { FirstPackageState, PackageMember, ScorecardResult, ScorecardState } from '#engine/index.js';

type PackageChange = Readonly<{ scopeId: string; commandId: string; previewDigest: string }>;
/** The product's own first package: `inspect` reads; `trust` and `install` are a person's card and refuse a preview that no longer holds. */
export interface AgentPackagePort {
  inspect(root: string, scopeId: string, options: ConfigLoadOptions): Promise<FirstPackageState>;
  /** What this person's policy allows, read before a card is shown (absent: not known, the decision itself refuses). */
  rights?(root: string, scopeId: string, options: ConfigLoadOptions): Promise<Readonly<{ trust: boolean; install: boolean }>>;
  /** `--verbose`: the signed persona and skill texts of a package that can be decided here. */
  text?(root: string, scopeId: string, options: ConfigLoadOptions): Promise<readonly Readonly<{ kind: 'agent' | 'skill'; id: string; text: string }>[]>;
  trust(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<FirstPackageState>;
  install(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<FirstPackageState>;
}

export interface ScorecardPort {
  inspect(root: string, scopeId: string, options: ConfigLoadOptions): Promise<ScorecardState>;
  apply(root: string, input: PackageChange, options: ConfigLoadOptions): Promise<ScorecardResult>;
}
/** Whether `deckent agents setup` can install the package here now; a failed read says no (a hint is never worth an error). */
export const firstAgentsInstallable = async (port: Pick<AgentPackagePort, 'inspect'> | undefined, root: string, scopeId: string, options: ConfigLoadOptions): Promise<boolean> =>
  ['untrusted', 'ready'].includes((await port?.inspect(root, scopeId, options).catch(() => null))?.state ?? '');
