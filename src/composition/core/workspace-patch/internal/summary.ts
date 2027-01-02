import { workTextProtection } from '#composition/core/secrets/index.js';
import { resolve } from 'node:path';
import { ArtifactError } from '#capabilities/index.js';
import { getConfigKnownSecrets, inspectProductDirectory, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS, type ConfigLoadOptions } from '#platform/index.js';
import { cardReadGit, FileArtifactStore, GitIntegrationTarget, openSqliteInventoryReader, openSqliteLedgerReadOnly, SqliteTargetQueue, resolveGitWorkTarget, selectWorkTarget } from '#adapters/index.js';
import { permitPatchStarts, queueSummaryBasis, readQueueCandidateEffect, workTargetAttemptAuthorization, verifiedPrincipal, DeliverySummaryApplication, RunPolicyAuthorization, queueCommandIds, WorkspacePatchApplication, WorkspacePatchError, deliverySummaryRequestSchema, workspacePatchChangeFacts,
  type DeliverySummary, type DeliverySummaryRequest, type PatchStarts, type WorkspacePatch } from '#engine/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { contextDispatchAuthorization, contextPolicySource } from '#composition/core/policy/index.js';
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
    const requests = input.map(raw => deliverySummaryRequestSchema.safeParse(raw).data ?? null);
    const out: (DeliverySummary | null)[] = requests.map(() => null);
    for (const scopeId of new Set(requests.flatMap(request => request ? [request.identity.scopeId] : []))) {
      const c = await loadConfiguredScopeContext(root, scopeId, options, 'read');
      const reader = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
      try {
        const attempts = contextDispatchAuthorization(c), artifacts = new FileArtifactStore({ root: await inspectProductDirectory(c.layout, 'artifacts'), maxBytes: c.config.artifacts.maxBytes });
        const patches = new WorkspacePatchApplication(reader, artifacts, verifiedPrincipal(c.principal), attempts, c.config.artifacts.maxBytes, selectWorkTarget(c.config.execution)?.scope?.mode ?? 'warn');
        // An advanced candidate or a part built on earlier parts may differ from the stored patch. All cards share one Git time bound.
        // That read needs the right to each of those parts and to the target, checked before any of it.
        const { execution } = c.config, rights = workTargetAttemptAuthorization(attempts, contextPolicySource(c), selectWorkTarget(execution)?.id ?? null, true); let since: number | undefined;
        const startsOf = permitPatchStarts(reader, artifacts, c.config.artifacts.maxBytes, identity => rights.authorizeIdentity('read-output', identity, c.principal));
        const ticketOf = async (commandId: string, identity: AttemptIdentity) => { const db = openSqliteLedgerReadOnly(await c.path(), c.config.storage.sqlite), queue = new SqliteTargetQueue(db);
          try { return queueSummaryBasis(commandId, identity, queue.load.bind(queue)); } finally { db.close(); } };
        type Ticket = Awaited<ReturnType<typeof ticketOf>> | undefined;
        const built = async (identity: AttemptIdentity, patch: WorkspacePatch, starts: PatchStarts | null, ticket: Ticket) => {
          if (!starts && ticket && ticket.basis.candidate?.effectiveVersion === patch.baseCommit)
            return workspacePatchChangeFacts(patch, await patches.scope(identity, patch), ticket.direction);
          if (!execution || ticket === null) return 'unread' as const;
          if (ticket && !ticket.basis.candidate) return null; // no candidate yet: no base to say it for
          await rights.authorizeIdentity('read-output', identity, c.principal);
          const began = since ??= Date.now(), resolved = await resolveGitWorkTarget(resolve(root), { ...execution, git: cardReadGit(execution.git, began) }, c.layout);
          const target = new GitIntegrationTarget({ ...execution.git, ...resolved.git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') },
            { ...c.config.artifacts.patchPreview, maxBytes: c.config.artifacts.maxBytes }, undefined, async () => starts, ticket ? 'queue' : undefined, { targets: execution.adoption.targets, store: reader });
          const effective = ticket ? await readQueueCandidateEffect(ticket.basis, reader, artifacts, c.config.artifacts.maxBytes, (manifest, stored) => target.effective(manifest, stored, began)) : await target.effective(null, patch, began);
          return effective ? workspacePatchChangeFacts(effective.patch, await patches.scope(identity, effective.patch), ticket?.direction, effective.merged) : 'unread' as const;
        };
        // REVISE 2734 R3: the same scope config snapshot's known secrets mask every card string (the shadow path already carries them).
        const { config, hidden } = await workTextProtection(c, options);
        const app = (ticket: Ticket) => new DeliverySummaryApplication({ store: reader, artifacts, runs: new RunPolicyAuthorization({ async load() { return c.document; } }), attempts, known: getConfigKnownSecrets(config), hideTitle: Boolean(hidden),
          // No retained patch (or an unreadable one) is no change evidence; a policy refusal stays a refusal (the application shows it as withheld).
          change: async identity => { try { const { patch, scope } = await patches.preview(identity);
            try { const starts = await startsOf(patch); if (starts || ticket !== undefined) return await built(identity, patch, starts, ticket); } catch (error) { return isAuthorizationRefusal((error as { code?: unknown } | null)?.code, { include: PERSON_AUTHORIZATION_REFUSALS }) ? 'refused' : 'unread'; }
            return workspacePatchChangeFacts(patch, scope); }
            catch (error) { if (error instanceof WorkspacePatchError || error instanceof ArtifactError) return null; throw error; } } });
        for (const [index, request] of requests.entries()) if (request?.identity.scopeId === scopeId) {
          const { ticketCommandId, ...query } = request;
          try {
            if (ticketCommandId) await attempts.authorizeIdentity('read-output', query.identity, c.principal);
            const ticket = ticketCommandId ? await ticketOf(ticketCommandId, query.identity) : undefined;
            if (ticket) query.verificationRunId = queueCommandIds(ticket.basis).verificationRun;
            out[index] = await app(ticket).describe(query, c.principal);
          } catch { out[index] = null; }
        }
      } finally { reader.close(); }
    }
    return Object.freeze(out);
  } catch (error) { throw queryFailure(error); }
}
