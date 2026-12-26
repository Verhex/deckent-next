import { resolve } from 'node:path';
import { ArtifactError } from '#capabilities/index.js';
import { getConfigKnownSecrets, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { FileArtifactStore, GitIntegrationTarget, openSqliteInventoryReader, resolveGitWorkTarget, selectWorkTarget } from '#adapters/index.js';
import { permitPatchStarts, WorkspaceIntegrationInspection, verifiedPrincipal, DeliverySummaryApplication, RunPolicyAuthorization, queueTicketCommandIds, WorkspacePatchApplication, WorkspacePatchError, deliverySummaryRequestSchema, workspacePatchChangeFacts,
  type DeliverySummary, type DeliverySummaryRequest, type PatchStarts, type WorkspacePatch } from '#engine/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

/**
 * TESLIM-KARTI-OZET (alpha.53 A3): the DeliverySummary of each delivery card, read in this process under the person's own grants (Run inspect,
 * Attempt read-output) with one scope context and ledger reader per scope. The git workspace adapter fills `change` from the retained patch and
 * its K6 scope. A card whose Run is absent or not inspectable gets null. Nothing is written; the result is a view, never authority.
 */
export async function describeConfiguredDeliverySummaries(root: string, input: readonly DeliverySummaryRequest[], options: ConfigLoadOptions = {}): Promise<readonly (DeliverySummary | null)[]> {
  try {
    // REVISE 2734 R4: one bad card (an invalid request, a failed read or projection) shows "not available" alone; it never blanks the batch.
    const requests = input.map(raw => { const parsed = deliverySummaryRequestSchema.safeParse(raw); if (!parsed.success) return null;
      const { ticketCommandId, ...request } = parsed.data;
      return ticketCommandId === undefined || request.verificationRunId !== null ? request : { ...request, verificationRunId: queueTicketCommandIds(request.identity.scopeId, ticketCommandId).verificationRun }; });
    const out: (DeliverySummary | null)[] = requests.map(() => null);
    for (const scopeId of new Set(requests.flatMap(request => request ? [request.identity.scopeId] : []))) {
      const c = await loadConfiguredScopeContext(root, scopeId, options, 'read');
      const reader = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
      try {
        const attempts = contextDispatchAuthorization(c), artifacts = new FileArtifactStore({ root: await inspectProductDirectory(c.layout, 'artifacts'), maxBytes: c.config.artifacts.maxBytes });
        const patches = new WorkspacePatchApplication(reader, artifacts, verifiedPrincipal(c.principal), attempts, c.config.artifacts.maxBytes, selectWorkTarget(c.config.execution)?.scope?.mode ?? 'warn');
        // Only a part built on other parts of a job with a permit is read from Git, all such cards of one call within one time bound: its stored patch is not what a yes changes.
        const startsOf = permitPatchStarts(reader, artifacts, c.config.artifacts.maxBytes), { execution } = c.config; let since: number | undefined;
        const built = async (identity: AttemptIdentity, patch: WorkspacePatch, starts: PatchStarts, ticket: string | undefined) => {
          if (!execution) return 'unread' as const;
          since ??= Date.now();
          const manifest = ticket === undefined ? null : (await new WorkspaceIntegrationInspection(reader, artifacts, verifiedPrincipal(c.principal), attempts, c.config.artifacts.maxBytes)
            .inspect({ schemaVersion: 1, identity, commandId: queueTicketCommandIds(identity.scopeId, ticket).candidate })).manifest;
          if (ticket !== undefined && !manifest) return null; // no candidate yet: no base to say it for
          const target = new GitIntegrationTarget({ ...execution.git, ...(await resolveGitWorkTarget(resolve(root), execution, c.layout)).git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') },
            { ...c.config.artifacts.patchPreview, maxBytes: c.config.artifacts.maxBytes }, undefined, async () => starts);
          const effective = await target.effective(manifest, patch, since);
          return effective ? workspacePatchChangeFacts(effective.patch, await patches.scope(identity, effective.patch)) : 'unread' as const;
        };
        // REVISE 2734 R3: the same scope config snapshot's known secrets mask every card string (the shadow path already carries them).
        const app = (ticket: string | undefined) => new DeliverySummaryApplication({ store: reader, artifacts, runs: new RunPolicyAuthorization({ async load() { return c.document; } }), attempts, known: getConfigKnownSecrets(c.config),
          // No retained patch (or an unreadable one) is no change evidence; a policy refusal stays a refusal (the application shows it as withheld).
          change: async identity => { try { const { patch, scope } = await patches.preview(identity);
            try { const starts = await startsOf(patch); if (starts) return await built(identity, patch, starts, ticket); } catch { return 'unread'; }
            return workspacePatchChangeFacts(patch, scope); }
            catch (error) { if (error instanceof WorkspacePatchError || error instanceof ArtifactError) return null; throw error; } } });
        for (const [index, request] of requests.entries()) if (request?.identity.scopeId === scopeId) out[index] = await app(input[index]!.ticketCommandId).describe(request, c.principal).catch(() => null);
      } finally { reader.close(); }
    }
    return Object.freeze(out);
  } catch (error) { throw queryFailure(error); }
}
