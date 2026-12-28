import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import type { ConfiguredRuntimeServiceObserver } from '#composition/core/runtime-service/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { createServiceSameTurnPlanning, planServiceRun } from '#composition/core/run-planner/index.js';
import { bindChatOperations, type InstallationCheck } from '#composition/core/chat-operations/index.js';
import { doctorVerdict, loadProposalViews } from '#surfaces/index.js';

/** Owner 379: the chat's `installation.check` is `deckent doctor`'s own read-only measurement over the same host; the host loads at the first ask. */
const checkInstallation: InstallationCheck = async (root, options, signal) =>
  doctorVerdict(root, (await import('./host.js')).createCliHost({ root, locale: 'en', signal }), options);

/** Composition binds the local runtime host; the CLI owns signal handling and rendering. */
export async function startConfiguredCliRuntimeService(projectRoot: string, observer: ConfiguredRuntimeServiceObserver,
  options: ConfigLoadOptions = {}) {
  return startConfiguredRuntimeService(projectRoot, observer, options, { planWork: planServiceRun, planSameTurn: createServiceSameTurnPlanning, chatOperations: bindChatOperations(checkInstallation), // alpha.64 B: a chat turn's `propose_work` plans in the service
    proposalViews: () => loadProposalViews().then(([planning, config]) => ({ cardLines: planning.brainProposalCardLines, schemaChoices: config.configSchemaChoices })) });
}
