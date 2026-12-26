import { localPrincipalChannel, openSqliteInventoryReader, openSqliteRunProposalReader } from '#adapters/index.js';
import { assertAuthorityWitness, RunPolicyAuthorization, withdrawWorkPermit, type AuthorityWitness } from '#engine/index.js';
import { ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';

/** `commandId` = the proposal command on an open plan card: its job may not exist yet. */
type Input = Readonly<{ scopeId: string; runId: string; commandId?: string }>;
/** Whether the person can see this job here. A job they may not inspect answers exactly like one that does not exist. */
async function visibleJob(c: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, { scopeId, runId, commandId }: Input): Promise<boolean> {
  if (!await new RunPolicyAuthorization(contextPolicySource(c)).mayInspect({ scopeId, runId }, c.principal)) return false;
  const sqlite = c.config.storage.sqlite, runs = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: sqlite.busyTimeoutMs });
  try { if (await runs.loadRun(scopeId, runId)) return true; } finally { runs.close(); }
  if (commandId === undefined) return false;
  const proposals = await openSqliteRunProposalReader(await c.path(), sqlite);
  try { const plan = await proposals.loadProposal(scopeId, commandId); return plan !== null && ('proposal' in plan ? plan.proposal.runId : plan.runId) === runId; } finally { proposals.close(); }
}
/** Owner 373: a person at a terminal takes a job's permit back (sealed audit, append-only). From the next check on, that job's deliveries ask. A job that is
 * not there is refused: "withdrawn" would leave the permit of the job the person meant. */
export async function withdrawConfiguredWorkPermit(root: string, input: Input, options: ConfigLoadOptions, witness: AuthorityWitness): Promise<void> {
  try {
    await assertAuthorityWitness('work-permit-withdraw', localPrincipalChannel(), witness);
    const c = await loadConfiguredScopeContext(root, input.scopeId, options, 'write'), { scopeId, runId } = input;
    if (!await visibleJob(c, input)) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: runId } });
    await withScopeAudit(c, audit => withdrawWorkPermit(audit, { scopeId, runId, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now() }));
  } catch (error) { throw queryFailure(error); }
}
