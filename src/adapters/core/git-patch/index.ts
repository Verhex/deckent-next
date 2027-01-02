export { GitWorkspacePatchSource } from './internal/source.js';
export { gitDockerAttemptCustody } from './internal/custody.js';
export { cardReadGit } from './internal/card-read.js';
export { GitIntegrationTarget } from './internal/integration-target.js';
export { GitIntegrationDelivery } from './internal/delivery.js';
export { GitWorkingTreeDelivery, rollbackStarted } from './internal/working-tree.js';
export { captureWorkingTreeBase, removeRunBase, sweepRunBases, workingTreeRemovalPatterns, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ type WorkingTreeBase } from './internal/working-tree-base.js';
export { GitIntegrationAdoption } from './internal/adoption.js';
export { GIT_QUEUE_DISPLAY, GitQueueTarget } from './internal/queue-target.js';
export { gitQueueCandidateSource } from './internal/queue-source.js';
/** Pure snapshot helpers exposed for contract tests and future non-Git patch sources; they grant no custody. */
export { SnapshotBudget, gitFailure, gitBlobOid, hashAlgorithmOf, listBase, readBaseBlobs, readWorkspace, completeHiddenBase, diffAgainstBase, snapshotDigest } from './internal/snapshot.js';
export type { Snapshot, BaseEntry, BaseListing } from './internal/snapshot.js';
/** The shared local-only Git invocation construction (network-denial args/env), exposed for a contract test to
 * assert its exact contents rather than only its effect. */
export { GIT_LOCAL_ENV, localGitArgs } from './internal/local-git.js';
export { applyAcceptedPredecessorPatches } from './internal/handoff-start.js';
export { withAttemptCopy } from './internal/check-copy.js';
export { inspectGitDeliveryDirectory } from './internal/git-command.js';
