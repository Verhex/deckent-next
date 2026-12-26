import type { Policy, RunProposalBinding, StandingDecision, TaskGraph, VerifiedPrincipal } from '#domain/index.js';

/** Owner 375: the standing permit that carries a job, already checked by its owner, which also writes the decision. */
export type StandingUse = Readonly<{ permitId: string; decision(approvalId: string, requestDigest: string, atMs: number): StandingDecision }>;
/** One job as a standing start permit sees it. `asked` = this command already has a card of its own; `unresolved` = earlier work the person has not settled. */
export type StandingStartRequest = Readonly<{ scopeId: string; runId: string; graph: TaskGraph; proposal: RunProposalBinding; principal: VerifiedPrincipal; policy: Policy;
  asked: boolean; unresolved: boolean; sealedInputs: boolean; agentsChanged: boolean }>;
/** Decides alone whether a standing permit carries a job. Synchronous: it is asked again inside the Run's own write. `refused` is what the card says, null = nothing. */
export interface StandingStarts { use(job: StandingStartRequest): Readonly<{ use: StandingUse }> | Readonly<{ refused: string | null }>; digest(scopeId: string, permitId: string): string | null }
