import { randomUUID } from 'node:crypto';
import { SystemTrustedClock, ErrorRegistry, setupInitStep, type ConfigLoadOptions } from '#platform/index.js';
import { verifiedPrincipal, authenticate, RunApplication, runCommandSchema, RunPolicyAuthorization, RunCancellationCoordinator, type RunCommand } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { createRecordedCancellationDelivery } from './cancellation-runtime.js';
import { releaseProvenCancelledAttempt } from './reconcile.js';
/** Explicit delivery, separate from request-only SDK entry. Current Run and per-Attempt policy gate
 * every delivery; stopped containers stay retained until independent output durability/release.
 */
export async function deliverConfiguredRunCancellation(projectRoot: string, input: RunCommand, options: ConfigLoadOptions = {}) {
  try {
    const command = runCommandSchema.parse(input);
    const { config, layout, document, principal, path } = await loadConfiguredScopeContext(projectRoot, command.scopeId, options, 'write');
    const verifier = verifiedPrincipal(principal); const authorization = new RunPolicyAuthorization({ async load() { return document; } });
    const actor = await authenticate(verifier, undefined, command.scopeId);
    await authorization.authorize('cancel', command, actor);
    if (!config.cancellation) throw ErrorRegistry.createError('CANCELLATION_NOT_CONFIGURED', {
      params: { missing: 'cancellation', init: await setupInitStep(layout, command.scopeId) },
    });
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });

    let delivered, unresolved: import('#domain/index.js').AttemptIdentity[] = [];
    try {
      const runs = new RunApplication(store, verifier, authorization);
      // No runtime dependency is touched for an attempt that has never been dispatched.
      // Each attempt has its own immutable profile; never share one mutable configuration across workers.
      const clock = new SystemTrustedClock();
      const delivery = createRecordedCancellationDelivery(store, config, layout, principal, verifier);
      const coordinator = new RunCancellationCoordinator(runs, store, delivery, config.cancellation, { now: () => clock.sample().wallMs, token: randomUUID });
      delivered = await coordinator.cancel(command);
      // 246a: an attempt left unresolved (its outcome unknown) may free its slot below, on a machine proof only.
      const run = await store.loadRun(command.scopeId, command.runId), ids = new Set(delivered.outcomes.filter(row => row.status === 'unresolved').map(row => row.attemptId));
      unresolved = (run?.bindings ?? []).filter(binding => ids.has(binding.identity.attemptId)).map(binding => binding.identity);
    } finally { store.close(); }
    const released = [];
    for (const identity of unresolved) { const outcome = await releaseProvenCancelledAttempt(projectRoot, identity, options).catch(() => null); if (outcome) released.push(outcome); }
    return Object.freeze({ schemaVersion: 1 as const, layout, delivery: delivered, ...(released.length ? { released } : {}) });
  } catch (error) { throw queryFailure(error); }
}
