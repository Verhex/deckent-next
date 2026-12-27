import type { Policy, RunProposalBinding, StandingDecision, TaskGraph, VerifiedPrincipal } from '#domain/index.js';

/** Owner 375: the standing permit that carries a job, already checked by its owner, which also writes the decision. */
/** `atMs` = the one moment the limit was checked at: its decision is sealed with it, and the Run counts from the one inside its own write. `summary` = what the sealed request says; the ordinary card has its own words. */
export type StandingUse = Readonly<{ permitId: string; atMs: number; summary?: string; decision(approvalId: string, requestDigest: string): StandingDecision }>;
/** One job as a standing start permit sees it. `asked` = this command already has a card of its own; `unresolved` = earlier work the person has not settled;
 * `under` = the limit it was already allowed by: no other one carries it. */
export type StandingStartRequest = Readonly<{ scopeId: string; runId: string; graph: TaskGraph; proposal: RunProposalBinding; principal: VerifiedPrincipal; policy: Policy;
  asked: boolean; under?: string | undefined; unresolved: boolean; sealedInputs: boolean; agentsChanged: boolean }>;
/** Decides alone whether a standing permit carries a job. Synchronous: it is asked again inside the Run's own write. `refused` is what the card says, null = nothing. */
export interface StandingStarts { use(job: StandingStartRequest): Readonly<{ use: StandingUse }> | Readonly<{ refused: string | null }>; digest(scopeId: string, permitId: string): string | null }
