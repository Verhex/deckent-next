import { inventoryReadsPerCall } from '#adapters/index.js';
import { RunInspectionApplication, RunPolicyAuthorization, repeatHold, verifiedPrincipal, type PolicySource, type RunQuery } from '#engine/index.js';
import { ErrorRegistry, type DeckentError } from '#platform/index.js';
import { queryFailure } from './map.js';

/** The caller's read context of one scope (its policy, verified principal and ledger), as `loadConfiguredScopeContext(..., 'read')` returns it. */
export interface ExitEvidenceRead {
  readonly config: { readonly storage: { readonly sqlite: { readonly busyTimeoutMs: number } } };
  readonly document: Awaited<ReturnType<PolicySource['load']>>;
  readonly principal: Parameters<typeof verifiedPrincipal>[0];
  readonly path: () => Promise<string>;
}
/** Whether the Run holds unreconciled worker exit evidence, under the caller's own Run read authority; undefined = no such Run is visible, or an effect of it is unsettled. */
export async function inspectExitReconciliation(query: RunQuery, { config, document, principal, path }: ExitEvidenceRead): Promise<boolean | undefined> {
  const { loadRun } = inventoryReadsPerCall(path, { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
  const run = await new RunInspectionApplication({ loadRun }, verifiedPrincipal(principal), new RunPolicyAuthorization({ async load() { return document; } })).inspect(query);
  const hold = run ? repeatHold(run) : 'unknown';
  return hold === 'unknown' ? undefined : hold === 'pending';
}
/** K09 R8: the person-facing failure of a Run-bound operation. A failure whose next step repeats the work (`ErrorRegistry.repeatsWork`) reads
 * its Run's exit evidence first: missing evidence names the reconcile step, an unreadable Run the inspect step; any other failure is unchanged. */
export async function runBoundFailure(error: unknown, run: { readonly scopeId: string; readonly runId: string } | undefined,
  read: (scopeId: string) => Promise<ExitEvidenceRead>): Promise<DeckentError> {
  const failure = queryFailure(error);
  if (run === undefined || !ErrorRegistry.repeatsWork(failure.code)) return failure;
  const pending = await read(run.scopeId).then(context => inspectExitReconciliation({ schemaVersion: 1, scopeId: run.scopeId, runId: run.runId }, context), () => undefined)
    .catch(() => undefined);
  return ErrorRegistry.withExitReconciliation(failure, pending, run);
}
