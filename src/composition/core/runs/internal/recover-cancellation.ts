import { randomUUID } from 'node:crypto';
import { SystemTrustedClock, ErrorRegistry, setupInitStep, type ConfigLoadOptions } from '#platform/index.js';
import { verifiedPrincipal, authenticate, cancellationRecoveryCommandSchema, CancellationRecoveryApplication, DispatchInventoryPolicyAuthorization,
  RunPolicyAuthorization, type CancellationRecoveryCommand } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { createRecordedCancellationDelivery } from './cancellation-runtime.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';

/** Manually drain one bounded page of durable cancellation intent. This does not host a daemon
 * or register an automatic startup loop. */
export async function recoverConfiguredCancellations(projectRoot: string, input: CancellationRecoveryCommand, options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create') {
  try {
    const command = cancellationRecoveryCommandSchema.parse(input);
    const { config, layout, principal, path } = await loadConfiguredScopeContext(projectRoot, command.scopeId, options, 'write', undefined, undefined, firstUse);
    const verifier = verifiedPrincipal(principal);
    const source = contextPolicySource({ layout, config });
    const scope = new DispatchInventoryPolicyAuthorization(source);
    const actor = await authenticate(verifier, undefined, command.scopeId);
    await scope.authorize(command.scopeId, actor);
    if (!config.cancellation) throw ErrorRegistry.createError('CANCELLATION_NOT_CONFIGURED', { params: { missing: 'cancellation', init: await setupInitStep(layout, command.scopeId) } });
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });

    try {
      const clock = new SystemTrustedClock();
      const delivery = createRecordedCancellationDelivery(store, config, layout, principal, verifier);
      const application = new CancellationRecoveryApplication(store, verifier, scope, new RunPolicyAuthorization(source), delivery,
        { ...config.cancellation, maxPageSize: config.cancellation.recoveryPageSize }, { now: () => clock.sample().wallMs, token: randomUUID });
      return Object.freeze({ schemaVersion: 1 as const, layout, recovery: await application.drain(command) });
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
