import { workSecretContext } from '#composition/core/secrets/index.js';
import { assertWorkGraph, brainInputDigest } from '#capabilities/index.js';
import { observePlanningSpending, withPlanningSpending, type InspectPlanningSpending } from './planning-spending.js';
import type { ApprovalRecord, RunProposal } from '#domain/index.js';
import { isCodedError, SystemTrustedClock, getConfigKnownSecrets, type ConfigLoadOptions } from '#platform/index.js';
import { GitQueueTarget, localPermitEpoch, openSqliteRunProposalStore, openSqliteRunProposalReader, openSqliteModelCatalogReader, extractOpenAiChatTextFromInvocation, withLocalPrincipalChannel, localPrincipalPeer, localPrincipalSurface } from '#adapters/index.js';
import { composeRunWorkPermit, verifiedPrincipal, agentSelectionSummary, approvedRunProposal, assertRunProposalSource, configuredProposalRegistry, RunProposalApplication, RunProposalInspectionApplication, RunPolicyAuthorization, parseRunProposal,
  runProposalQuerySchema, type RunProposalQuery, type RunProposalResult, type RunPackageCardCheck } from '#engine/index.js';
import { listsSealedPackages, workPermitSetting, workPermitTargetRef } from './work-permit.js';
import { loadConfiguredScopeContext, personMarkerFloor, personWitness } from '#composition/core/scoped-request/index.js';
import { readConfiguredRunBudget, classifyConfiguredRunSpending } from './budget.js';
import { inspectConfiguredModelInvocation } from '#composition/core/model-invocation/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadRunAdmissionContext, withConfiguredRunAdmission } from './create.js';
export async function proposeConfiguredRun(projectRoot: string, input: RunProposal, options: ConfigLoadOptions & { signal?: AbortSignal } = {}, checkPackageCard?: RunPackageCardCheck) {
  return propose(projectRoot, input, options, undefined, checkPackageCard);
}
type AssertTurnSource = (value: RunProposal, known: ReturnType<typeof getConfigKnownSecrets>) => void;
/** Both sends verify the same proposal against the masking snapshot loaded for that send. */
export function bindConfiguredTurnProposal(projectRoot: string, input: RunProposal, options: ConfigLoadOptions,
  inspect: InspectPlanningSpending, assertSource: AssertTurnSource, checkPackageCard?: RunPackageCardCheck) {
  const proposal = parseRunProposal(input);
  return () => propose(projectRoot, proposal, options, { inspect, verify: assertSource }, checkPackageCard);
}
async function propose(projectRoot: string, input: RunProposal, options: ConfigLoadOptions,
  turnSource?: { inspect: InspectPlanningSpending; verify: AssertTurnSource }, checkPackageCard?: RunPackageCardCheck) {
  try {
    const proposal = parseRunProposal(input), context = await loadRunAdmissionContext(projectRoot, proposal, options)
      // Only a recorded plan goes on, to be settled as refused; 'require' creates nothing and a new plan is refused again before any write.
      .catch(async error => { if (!isCodedError(error, 'WORK_TEXT_SECRET_REFUSED')) throw error;
        return await loadConfiguredScopeContext(projectRoot, proposal.scopeId, options, 'write', undefined, undefined, 'require').catch(() => { throw error; }); });
    const spending = checkPackageCard ? await observePlanningSpending(projectRoot, proposal, options, turnSource?.inspect) : undefined;
    const result = await withConfiguredRunAdmission(projectRoot, context, options, async (runs, authority, warnings, agents, versions, known) => {
      const withInstructions = (value: RunProposalResult): RunProposalResult => {
        const withheld = warnings({ tasks: [] }).find(row => row.code === 'WORKER_INSTRUCTIONS_WITHHELD');
        return withheld ? Object.freeze({ ...value, instructionsWithheld: withheld }) : value;
      };
      const store = await openSqliteRunProposalStore(await context.path(), context.config.storage.sqlite);
      try {
        return withInstructions(await new RunProposalApplication(store, verifiedPrincipal(context.principal), authority, runs, {
          deliveryTargetRefusal: GitQueueTarget.targetRefusal, registry: configuredProposalRegistry(context.config.admission), clock: new SystemTrustedClock(),
          loadBudget: scopeId => readConfiguredRunBudget(projectRoot, scopeId, options), selectAgents: async value => agentSelectionSummary(await agents(value.graph, context.config.admission?.registry, value.scopeId)),
          classifySpending: (value, pending) => classifyConfiguredRunSpending(projectRoot, value, options,
            async () => openSqliteModelCatalogReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs }), versions, pending),
          // Owner 373: off by default; the setting, target and limits come from this installation, never from the proposal.
          permit: async (value, binding, now) => composeRunWorkPermit({ epoch: workPermitSetting(context.config.execution)?.enabled ? await localPermitEpoch(context.layout, true).catch(() => null) : null, setting: workPermitSetting(context.config.execution), targetRef: workPermitTargetRef(context.config.execution),
            runId: value.runId, graph: value.graph, binding, reattempts: context.config.targetQueue.reattempts, packages: listsSealedPackages(context.config, value.graph), registry: configuredProposalRegistry(context.config.admission), known, now }),
          // Owner 375: read from the calling process by this host, never from the proposal or the channel the client names. Chat and Desktop work has a person in front of it: its start asks.
          origin: async () => {
            if (context.config.approvals.startPermit?.enabled !== true || checkPackageCard || turnSource || localPrincipalSurface() === 'desktop' || !await personMarkerFloor(projectRoot, options)) return undefined;
            const grade = await personWitness(projectRoot, options).grade();
            return grade === 'person' ? 'person-witnessed' : grade === 'marked-terminal' ? 'marked-automation' : 'no-person-witness';
          },
          async verifyIntent(value, intent) {
            if (value.source.kind !== 'model' || value.source.contribution?.inputDigest !== brainInputDigest(intent.command, known))
              throw queryFailure({ code: 'RUN_PROPOSAL_COMMAND_CONFLICT' });
          },
          async verifySource(value) {
            if (value.source.kind === 'human') return;
            if (turnSource) {
              try { await turnSource.inspect(); }
              catch { throw queryFailure({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }); }
              turnSource.verify(value, known);
              return;
            }
            const reference = value.source.receipt, query = { schemaVersion: 2 as const, scopeId: value.scopeId, invocationId: reference.invocationId, reference: reference.reference };
            // The receipt under the caller's own inspect authority; a Brain contribution's retained answer is read as the system's integrity check
            // (alpha.64, lead option b: the installation person's channel, as turn.ts classifies retained content): it never reaches the caller
            // (the AI actor holds no inspect-content), only this check's verdict does.
            const inspected = await inspectConfiguredModelInvocation(projectRoot, query, options);
            const content = value.source.contribution ? (await withLocalPrincipalChannel(undefined, () => inspectConfiguredModelInvocation(projectRoot,
              { ...query, includeResponseContent: true }, options), localPrincipalPeer())).responseContent : undefined;
            const text = content?.kind === 'native-response' && inspected.invocation ? extractOpenAiChatTextFromInvocation({ replayed: true,
              receipt: inspected.invocation, response: content.response, contentStatus: 'retained', purge: null }) : null;
            assertRunProposalSource(value, inspected.invocation, text, known);
          },
        }).propose(proposal, undefined, checkPackageCard && ((draft, card) =>
          checkPackageCard(withInstructions(spending ? { ...draft, planningSpending: spending } : draft), card))));
      } finally { store.close(); }
    });
    if (checkPackageCard) return spending ? Object.freeze({ ...result, planningSpending: spending }) : result;
    return await withPlanningSpending(projectRoot, result, options, turnSource?.inspect);
  } catch (error) { throw queryFailure(error); }
}
/** After a person's fresh yes the service sends the requester's stored proposal once more as that same MCP actor: the ordinary admission checks everything
 * again and consumes the approval. The person's own process is not passed on; it witnesses their decision, never this admission. */
export async function startApprovedRunProposal(projectRoot: string, record: ApprovalRecord, options: ConfigLoadOptions & { signal?: AbortSignal } = {}): Promise<void> {
  await withLocalPrincipalChannel('mcp', async () => {
    const context = await loadConfiguredScopeContext(projectRoot, record.request.scopeId, options, 'read');
    const reader = await openSqliteRunProposalReader(await context.path(), context.config.storage.sqlite);
    const proposal = await approvedRunProposal(record, context.principal, (scopeId, commandId) => reader.loadProposal(scopeId, commandId)).finally(() => { reader.close(); });
    if (proposal) await proposeConfiguredRun(projectRoot, proposal, options);
  });
}
export async function inspectConfiguredRunProposal(projectRoot: string, input: RunProposalQuery, options: ConfigLoadOptions = {}) {
  try {
    const query = runProposalQuerySchema.parse(input), context = await loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'read');
    // Lazy read-only connection: policy precedes even the ledger path/read; no keys, migrations or writer.
    const result = await new RunProposalInspectionApplication({ async loadProposal(scopeId, commandId) {
      const reader = await openSqliteRunProposalReader(await context.path(), context.config.storage.sqlite);
      try { return await reader.loadProposal(scopeId, commandId); } finally { reader.close(); }
    } }, verifiedPrincipal(context.principal),
    new RunPolicyAuthorization(contextPolicySource(context)), configuredProposalRegistry(context.config.admission)).inspect(query);
    if (result && 'proposal' in result && result.proposal.status === 'pending')
      assertWorkGraph(result.proposal.proposal.graph, getConfigKnownSecrets((await workSecretContext(context, options)).config));
    return result ? await withPlanningSpending(projectRoot, result, options) : null;
  } catch (error) { throw queryFailure(error); }
}
