import { createLocalPeerSession, openLocalIntegrityAuthority, type LocalPeerIdentity } from '#adapters/index.js';
import { inspectMaskedOperation, OperationPolicyAuthorization, runtimeOperationQuerySchema,
  approvalRequestDigest, operationApprovalActionDigest, verifyApproval } from '#engine/index.js';
import { EffectError } from '#domain/index.js';
import { SystemTrustedClock, type ConfigLoadOptions } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { withPeerInventory } from '#composition/core/scoped-request/index.js';

/** Trusted peer only. This path has no target, approval broker, writer or request-selectable response shape. */
export async function inspectMaskedPeerOperation(root: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions = {}) {
  const parsed = runtimeOperationQuerySchema.safeParse(input);
  if (!parsed.success) throw queryFailure(parsed.error);
  const { scopeId, commandId } = parsed.data;
  return withPeerInventory(root, scopeId, options, peer, async ({ config, layout, principal }, store) => {
    const clock = new SystemTrustedClock();
    const sessions = await createLocalPeerSession(peer, principal.scopeIds, config.approvals.sessionTtlMs, clock);
    const authorization = new OperationPolicyAuthorization(contextPolicySource({ layout, config }));
    const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, false);
    const view = await inspectMaskedOperation({ store, sessions, authorization, clock }, scopeId, commandId, intent => {
      const { approval, command, targetBinding, actor, inputDigest } = intent;
      if (!targetBinding || (!approval && intent.descriptor.approval === 'required')) throw new EffectError('EFFECT_CORRUPT');
      if (!approval) return;
      const record = verifyApproval(store.loadOperationApproval(scopeId, approval.approvalId), integrity);
      const expected = operationApprovalActionDigest(scopeId, { kind: 'operation', operation: command.operation, target: command.target,
        commandId, inputDigest, targetBinding, expectedVersion: command.expectedVersion, compensates: command.compensates ?? null }, actor);
      if (record.status !== 'decided' || record.decision?.decision !== 'allow' || record.request.actionDigest !== expected
        || approval.actionDigest !== expected || record.decision.requestDigest !== approvalRequestDigest(record.request)) throw new EffectError('EFFECT_CORRUPT');
    });
    if ((await openLocalIntegrityAuthority(layout, config.approvals.keyFile, false)).keyId !== integrity.keyId) throw new EffectError('EFFECT_CORRUPT');
    return view;
  });
}
