import type { StartPermitAsk, StartPermitStatus, StartPermitTerms } from '#engine/index.js';
import type { ConfigLoadOptions, RuntimeBuildMatch } from '#platform/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import type { TerminalLaunchContext } from '#surfaces/core/cli-terminal/index.js';
import type { RunAdmissionHandler, RunDeliveryAdmissionHandler, RunReservationHandler } from './run.js';
import type { RunProposalHandler } from './run-proposal.js';

/** The host operations the `run`, `do`, `report` and `inventory` commands use; the CLI's full command context satisfies it. */
export interface RunCommandContext extends CliBaseContext, Pick<TerminalLaunchContext, 'applyRunLifecycle' | 'deliverRunCancellation' | 'inspectRun' | 'inspectRunControl' | 'planRun'
  | 'inspectInventory' | 'inspectSurfaceRunIds' | 'readDeliveryRuns' | 'configChoiceSources' | 'listApprovals' | 'withdrawWorkPermit' | 'inspectRunProposal'> {
  /** BeUser D-08: the newest refused work requests of a scope (sealed audit records), newest first. */
  listRefusedRequests?: (root: string, scopeId: string, limit: number, options: ConfigLoadOptions) => Promise<readonly Readonly<{ atMs: number; code: string; title: string }>[]>;
  /** Owner 375: the limit a person draws once, so that jobs nobody at a terminal stands behind start inside it. Drawing and taking back need the person at a terminal. */
  startPermit?: Readonly<{
    status(root: string, scopeId: string, options: ConfigLoadOptions): Promise<Readonly<{ enabled: boolean; status: StartPermitStatus | null }>>;
    /** Whether the running service follows this program's rules: another build may still honour a limit this one has ended. */
    serviceBuild(root: string, options: ConfigLoadOptions): Promise<RuntimeBuildMatch | 'stopped'>;
    preview(root: string, input: Readonly<{ scopeId: string; ask: StartPermitAsk }>, options: ConfigLoadOptions): Promise<StartPermitTerms>;
    draw(root: string, input: Readonly<{ scopeId: string; ask: StartPermitAsk; shown: StartPermitTerms }>, options: ConfigLoadOptions): Promise<void>;
    withdraw(root: string, input: Readonly<{ scopeId: string; shown: Pick<StartPermitStatus['permit'], 'permitId' | 'digest'> }>, options: ConfigLoadOptions): Promise<readonly string[]>;
  }>;
  proposeRun?: RunProposalHandler;
  createRun?: RunAdmissionHandler;
  createDeliveryRun?: RunDeliveryAdmissionHandler;
  reserveRunTasks?: RunReservationHandler;
  /** Set by the CLI entry when it repaired this call's binding for a local hold or resume: the control must still find it (owner 2026-11-27). */
  repairedRunControlBinding?: string;
}
