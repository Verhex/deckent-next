import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import type { ConfiguredRuntimeServiceObserver } from '#composition/core/runtime-service/index.js';
import { executionEndpointIsLocal } from '#adapters/index.js';
import { t, type ConfigLoadOptions } from '#platform/index.js';
import { createServiceSameTurnPlanning, planServiceRun } from '#composition/core/run-planner/index.js';
import { deliveryRunIds, bindChatOperations, type InstallationCheck } from '#composition/core/chat-operations/index.js';
import { doctorVerdict, loadProposalViews } from '#surfaces/index.js';

/** Owner 379: the chat's `installation.check` is `deckent doctor`'s own read-only measurement over the same host; the host loads at the first ask.
 * A chat question starts no remote request: with a container endpoint that is not on this machine its Docker rows are not measured, and the answer says so. */
const checkInstallation: InstallationCheck = async (root, options, signal) => {
  const host = (await import('./host.js')).createCliHost({ root, locale: 'en', signal });
  if (await executionEndpointIsLocal(options.env ?? process.env)) return doctorVerdict(root, host, options);
  const verdict = await doctorVerdict(root, { ...host, inspectExecutionEnvironment: undefined, inspectWorkerImage: undefined, inspectWorkerKinds: undefined } as unknown as typeof host, options);
  return { ...verdict, rows: [...verdict.rows, { id: 'work.docker', state: 'untested', text: t('doctor.check.docker.unknown', {}, 'en'), next: 'deckent doctor' }] };
};

/** Composition binds the local runtime host; the CLI owns signal handling and rendering. */
export async function startConfiguredCliRuntimeService(projectRoot: string, observer: ConfiguredRuntimeServiceObserver,
  options: ConfigLoadOptions = {}) {
  return startConfiguredRuntimeService(projectRoot, observer, options, { planWork: planServiceRun, planSameTurn: createServiceSameTurnPlanning, chatOperations: bindChatOperations(checkInstallation), // alpha.64 B: a chat turn's `propose_work` plans in the service
    deliveryRunIds: (scope, prefix) => deliveryRunIds(projectRoot, options, scope, prefix), proposalViews: () => loadProposalViews().then(([planning, config]) => ({ cardLines: planning.brainProposalCardLines, schemaChoices: config.configSchemaChoices })) });
}
