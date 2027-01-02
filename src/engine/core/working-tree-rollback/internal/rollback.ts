import { AUDIT_PAGE_MAX, deliveryRollbackEvent, type AuditApplication } from '#engine/core/audit/index.js';
import { z } from 'zod';
import { attemptIdentitySchema, clientCommandIdSchema, identitySchema, sameAttemptIdentity } from '#domain/index.js';
import { EMPTY_KNOWN_SECRETS, ErrorRegistry, type KnownSecretSnapshot, type TrustedClock } from '#platform/index.js';
import { assertSessionActive, authenticateSession, type SessionAuthority, type SessionVerifier } from '#engine/core/authentication/index.js';
import type { DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import type { EffectConfirmation } from '#engine/core/effect/index.js';
import { deliverySummary, patchChangeDigests, WorkspacePatchError, type IntegrationDeliveryPlan, type IntegrationDeliveryStore, type IntegrationDeliveryTarget, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { requireDelivered, type IntegrationAdoptionStore } from '#engine/core/workspace-adoption/index.js';
import { type WorkspacePatchApplication } from '#engine/core/workspace-patch/index.js';

/** L1c (lead 2026-11-05): put back the files one written working-tree delivery (`deliveryCommandId`) replaced. */
export const workingTreeRollbackCommandSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  identity: attemptIdentitySchema, deliveryCommandId: identitySchema }).readonly();
export type WorkingTreeRollbackCommand = z.infer<typeof workingTreeRollbackCommandSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The working-tree target's undo: the delivered patch's `before` contents back, only while every path still holds its `after` (same lock and writer). */
export interface WorkingTreeRollbackTarget extends Pick<IntegrationDeliveryTarget, 'delivered'> {
  writtenPatch(plan: IntegrationDeliveryPlan, patch: WorkspacePatch): Promise<WorkspacePatch>;
  rollbackReceipt(plan: IntegrationDeliveryPlan, patch: WorkspacePatch): Promise<readonly string[] | null>;
  rollback(plan: IntegrationDeliveryPlan, patch: WorkspacePatch, settlement: { replay(): boolean; seal(): void }): Promise<readonly string[] | null> }

/** A delivery and the rollback command that sealed it are different keys. Only the same actor and input can replay. */
function rollbackReplay(audit: AuditApplication, command: WorkingTreeRollbackCommand, actor: { issuer: string; subject: string }, paths: number) {
  const { scopeId, runId, taskId, attemptId } = command.identity;
  let reversed = false;
  for (let after = 0; ;) {
    const page = audit.listKind(scopeId, 'delivery-rolled-back', after, AUDIT_PAGE_MAX);
    for (const { event: { subject, principal } } of page) {
      if (subject.kind !== 'delivery-rolled-back') continue;
      const same = subject.deliveryCommandId === command.deliveryCommandId;
      if (same && (subject.runId !== runId || subject.taskId !== taskId || subject.attemptId !== attemptId || subject.paths !== paths))
        throw new WorkspacePatchError('PATCH_CORRUPT');
      if (subject.commandId === command.commandId) {
        if (!same || principal.issuer !== actor.issuer || principal.subject !== actor.subject) throw ErrorRegistry.createError('RUN_COMMAND_CONFLICT');
        return true;
      }
      if (same) reversed = true;
    }
    if (page.length < AUDIT_PAGE_MAX) break;
    after = page.at(-1)!.sequence;
  }
  if (reversed) throw ErrorRegistry.createError('PATCH_ALREADY_ROLLED_BACK', { params: { scope: scopeId, run: runId, task: taskId } });
  return false;
}

/**
 * The one owner of a working-tree delivery's rollback. The same authority, session and card as the delivery it undoes (`deliver-integration`; the
 * company lever `deliver-working-tree` is the caller's authorization); the card shows every path going from the delivery's `after` back to its
 * `before`. Only a delivery the ledger and its journal prove written, of this exact attempt and patch, is rolled back. The ledger delivery stays.
 */
export class WorkingTreeRollbackApplication {
  constructor(private readonly patches: Pick<WorkspacePatchApplication, 'preview'>, private readonly target: WorkingTreeRollbackTarget,
    private readonly store: Pick<IntegrationAdoptionStore, 'findDelivery'> & Pick<IntegrationDeliveryStore, 'loadRun'>, private readonly sessions: SessionVerifier & SessionAuthority,
    private readonly authorization: DispatchIdentityAuthorization, private readonly clock: TrustedClock, private readonly confirmation: EffectConfirmation | undefined,
    private readonly settlement: { audit: AuditApplication; policyRevision: string },
    private readonly known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS) {}
  async rollback(input: unknown, credential?: unknown) {
    const command = workingTreeRollbackCommandSchema.parse(input), identity = command.identity, confirmation = this.confirmation;
    if (!confirmation) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); // an SDK caller has no person at a terminal for the card
    const verified = await authenticateSession(this.sessions, this.sessions, this.clock, credential, identity.scopeId);
    const authorize = () => this.authorization.authorizeIdentity('deliver-integration', identity, verified.principal);
    await authorize(); await confirmation.assertAvailable();
    const delivery = await requireDelivered(this.store, this.target, identity.scopeId, command.deliveryCommandId, record => sameAttemptIdentity(record.intent.command.identity, identity));
    const preview = await this.patches.preview(identity, credential), run = await this.store.loadRun(identity.scopeId, identity.runId), plan = delivery.intent.plan;
    if (!run || JSON.stringify(preview.receipt) !== JSON.stringify(delivery.intent.patch)) throw new WorkspacePatchError('PATCH_CORRUPT');
    const written = await this.target.writtenPatch(plan, preview.patch);
    const summary = deliverySummary(run, identity, written, this.known);
    const by = verified.session.principalRef, settlement = this.settlement;
    const replay = () => rollbackReplay(settlement.audit, command, by, summary.files.length);
    const result = (setAside: readonly string[], history?: 'replayed' | 'sealed') => Object.freeze({ schemaVersion: 1 as const,
      status: 'working-tree-rolled-back' as const, command, plan, paths: summary.files, ...(setAside.length ? { setAside } : {}), history });
    if (replay()) {
      const retained = await this.target.rollbackReceipt(plan, written);
      if (!retained) throw new WorkspacePatchError('PATCH_CORRUPT');
      return result(retained, 'replayed');
    }
    const confirm = await confirmation.confirm({ operation: 'rollback-working-tree', scopeId: identity.scopeId, commandId: command.commandId, actor: verified.session.principalRef,
      resource: plan.ref, from: plan.commit, to: plan.schemaVersion === 2 ? plan.effectiveBaseCommit : plan.baseCommit, runId: identity.runId, taskId: identity.taskId,
      ...summary, added: summary.removed, removed: summary.added, changes: patchChangeDigests(written, 'reverse') });
    await authorize(); await assertSessionActive(verified.session, this.sessions, this.clock); await confirm();
    const setAside = await this.target.rollback(plan, written, { replay, seal: () => {
      settlement.audit.record(deliveryRollbackEvent({ ...command, scopeId: identity.scopeId, principal: by,
        policyRevision: settlement.policyRevision, atMs: this.clock.sample().wallMs, paths: summary.files.length }));
    } });
    return setAside === null ? result([], 'sealed') : result(setAside);
  }
}
