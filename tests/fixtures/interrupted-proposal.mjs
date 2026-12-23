// A separate service process dies on the approved call, before tool settlement.
import { startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { proposeConfiguredRun } from '#composition/core/runs/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { loadProposalViews } from '#surfaces/index.js';

const [project, boundary, draft] = process.argv.slice(2);
let pending = false;
await startConfiguredRuntimeService(project, { async onPage() {}, async onError() {} }, { env: process.env }, {
  proposalViews: () => loadProposalViews().then(([planning, config]) => ({
    cardLines: planning.brainProposalCardLines, schemaChoices: config.configSchemaChoices,
  })),
  async planWork(root, { scopeId, commandId }, options) {
    const { principal: { id, issuer, subject } } = await loadConfiguredScopeContext(root, scopeId, options, 'write');
    if (pending && boundary === 'before') process.kill(process.pid, 'SIGKILL');
    const result = await proposeConfiguredRun(root, { ...JSON.parse(draft), scopeId, commandId, proposalId: commandId,
      runId: 'purchase', proposer: { id, issuer, subject } }, options);
    if (result.run && boundary === 'after') process.kill(process.pid, 'SIGKILL');
    pending = result.proposal.status === 'pending';
    return result;
  },
});
process.send('ready');
