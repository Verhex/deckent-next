import { sameAttemptIdentity, type AttemptIdentity } from '#domain/index.js';
import { integrationAdoptionCommandSchema, type IntegrationAdoptionCommand, type IntegrationAdoptionStore } from '#engine/core/workspace-adoption/index.js';
import type { EffectConfirmation } from '#engine/core/effect/index.js';
import { unconfirmedEffect, deliverySummary, patchChangeDigests, WorkspacePatchError, type WorkspacePatch, integrationDeliveryCommandSchema, integrationDeliveryIntentSchema, integrationDeliveryPlanSchema, type IntegrationManifest, type IntegrationDeliveryCommand, type IntegrationDeliveryRecord, type IntegrationDeliveryStore, type IntegrationDeliveryTarget, type IntegrationTarget } from '#engine/core/workspace-patch-contract/index.js';
import { EMPTY_KNOWN_SECRETS, type KnownSecretSnapshot, type TrustedClock } from '#platform/index.js';
import { authenticateSession, assertSessionActive, type SessionVerifier, type SessionAuthority } from '#engine/core/authentication/index.js';
import type { DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import { WorkspacePatchApplication } from './application.js';
import { WorkspaceIntegrationInspection, type IntegrationReader } from './inspection.js';
type CommandReader = Pick<IntegrationDeliveryStore, 'loadRun' | 'loadDelivery'> & Pick<IntegrationAdoptionStore, 'findDelivery' | 'loadAdoption'>
  & IntegrationReader & { assertUndelivered(identity: AttemptIdentity): void };

export type DeliveryRecoveryRequest = Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId' | 'attemptId'> & { commandId: string };
type Actor = IntegrationDeliveryRecord['intent']['actor'];
const sameActor = (actor: Actor, principal: Actor) => actor.id === principal.id && actor.subject === principal.subject && actor.issuer === principal.issuer;

/** The receipt selects the original intent. Never infer a candidate from receipt order or from the latest Attempt. */
export async function resolveDeliveryRecovery(store: Pick<CommandReader, 'loadRun' | 'findDelivery'>, request: DeliveryRecoveryRequest, principal: Actor) {
  const { scopeId, runId, taskId, attemptId, commandId } = request;
  const bound = (await store.loadRun(scopeId, runId))?.bindings.find(row => row.identity.taskId === taskId && row.identity.attemptId === attemptId);
  if (!bound) return { state: 'missing' } as const;
  const record = await store.findDelivery(scopeId, commandId);
  if (!record || !sameAttemptIdentity(record.intent.command.identity, bound.identity)) return { state: 'missing' } as const;
  if (!sameActor(record.intent.actor, principal)) return { state: 'actor' } as const;
  return { state: 'found', command: record.intent.command, plan: record.intent.plan } as const;
}

/** Journal evidence only. Absence cannot rule out a late submission by an outstanding caller. */
export async function inspectDeliveryCommand(store: CommandReader, identity: AttemptIdentity, principal: IntegrationDeliveryRecord['intent']['actor'],
  command?: IntegrationDeliveryCommand | IntegrationAdoptionCommand) {
  const run = await store.loadRun(identity.scopeId, identity.runId);
  if (!run?.bindings.some(row => sameAttemptIdentity(row.identity, identity))) throw new WorkspacePatchError('PATCH_CONFLICT');
  if (command && !sameAttemptIdentity(command.identity, identity)) throw new WorkspacePatchError('PATCH_CONFLICT');
  if (!command) { store.assertUndelivered(identity); return; }
  if (command.schemaVersion === 1) {
    const input = integrationDeliveryCommandSchema.parse(command);
    const record = await store.loadDelivery(input);
    if (!record) {
      const candidate = await store.loadIntegration({ schemaVersion: 1, identity, commandId: input.integrationCommandId });
      if (candidate?.manifest) return { state: 'absent' as const };
    } else if (sameActor(record.intent.actor, principal)) {
      const { ref, commit } = record.intent.plan;
      return record.delivered ? { state: 'completed' as const, ref, commit } : { state: 'started' as const };
    }
  } else {
    const input = integrationAdoptionCommandSchema.parse(command);
    const delivery = await store.findDelivery(identity.scopeId, input.deliveryCommandId);
    if (!delivery?.delivered || !sameAttemptIdentity(delivery.intent.command.identity, identity)) throw new WorkspacePatchError('PATCH_CONFLICT');
    const record = await store.loadAdoption(identity.scopeId, input.commandId);
    if (!record) return { state: 'absent' as const };
    const { intent } = record;
    if (intent.kind === 'adopt' && intent.targetRef === input.targetRef && intent.toCommit === delivery.intent.plan.commit && sameActor(intent.actor, principal) && JSON.stringify(intent.command) === JSON.stringify(input)) {
      return record.settled ? { state: 'completed' as const, ref: intent.targetRef, commit: intent.toCommit }
        : { state: record.released ? 'unapplied' as const : 'started' as const };
    }
  }
  throw new WorkspacePatchError('PATCH_CONFLICT');
}

/** Delivers through its target: an immutable Git reference, or (a working-tree target) the patch written into the checkout's files. Never accepts a Task. */
export class WorkspaceDeliveryApplication {
  constructor(private readonly patches: WorkspacePatchApplication, private readonly inspection: WorkspaceIntegrationInspection,
    private readonly candidate: IntegrationTarget, private readonly target: IntegrationDeliveryTarget,
    private readonly store: IntegrationDeliveryStore, private readonly sessions: SessionVerifier & SessionAuthority,
    private readonly authorization: DispatchIdentityAuthorization, private readonly clock: TrustedClock, private readonly confirmation: EffectConfirmation = unconfirmedEffect, private readonly known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS) {}
  private async assertObservation(manifest: IntegrationManifest, patch: WorkspacePatch) {
    const observed = await this.candidate.observe(patch);
    if (observed.head !== (manifest.schemaVersion === 2 ? manifest.effectiveBaseCommit : patch.baseCommit)) throw new WorkspacePatchError('PATCH_BASE_ADVANCED');
    if (observed.digest !== manifest.observation) throw new WorkspacePatchError('PATCH_CONFLICT');
  }
  async deliver(input: unknown, credential?: unknown, first = false) {
    const command = integrationDeliveryCommandSchema.parse(input);
    const verified = await authenticateSession(this.sessions, this.sessions, this.clock, credential, command.identity.scopeId);
    const authorize = () => this.authorization.authorizeIdentity('deliver-integration', command.identity, verified.principal);
    await authorize();
    const actor = verified.session.principalRef;
    const previous = await this.store.loadDelivery(command);
    if (previous && JSON.stringify(previous.intent.actor) !== JSON.stringify(actor)) throw new WorkspacePatchError('PATCH_CONFLICT');
    const files = this.target.application === 'working-tree';
    const result = (record: IntegrationDeliveryRecord, setAside: readonly string[] | void = []) => Object.freeze({ schemaVersion: 1 as const, status: files ? 'working-tree-delivered' as const : 'reference-delivered' as const,
      command: record.intent.command, plan: record.intent.plan, manifest: record.intent.manifest, application: files ? 'working-tree' as const : 'reference-only' as const, ...(setAside?.length ? { setAside } : {}) });
    if (previous?.delivered) return result(previous);
    let publication = previous && await this.target.lockPublication?.(previous.intent.plan);
    try {
      // A crash after atomic Git publication can settle from exact reference custody, without rebuilding or reapplying.
      if (previous && await this.target.delivered(previous.intent.plan)) {
        await authorize(); await assertSessionActive(verified.session, this.sessions, this.clock);
        return result(await this.store.finishDelivery(previous.intent));
      }
      await this.confirmation.assertAvailable();
      const inspected = await this.inspection.inspect({ schemaVersion: 1, identity: command.identity, commandId: command.integrationCommandId }, credential);
      if (!inspected.manifest || !inspected.receipt) throw new WorkspacePatchError('PATCH_INTEGRATION_PENDING');
      const preview = await this.patches.preview(command.identity, credential);
      const effective = await this.candidate.effective?.(inspected.manifest, preview.patch), applied = effective?.patch;
      const publicationPatch = effective?.merged ? effective.patch : preview.patch;
      this.patches.assertScope(applied ? await this.patches.scope(command.identity, applied) : preview.scope); // K6 enforce: refused before the delivery intent or any Git reference is written
      await this.candidate.verify(inspected.manifest, preview.patch);
      if (JSON.stringify(inspected.manifest.patch) !== JSON.stringify(preview.receipt)) throw new WorkspacePatchError('PATCH_CORRUPT');
      await this.assertObservation(inspected.manifest, preview.patch);
      const run = await this.store.loadRun(command.identity.scopeId, command.identity.runId);
      if (!run) throw new WorkspacePatchError('PATCH_CORRUPT');
      const summary = deliverySummary(run, command.identity, applied ?? preview.patch, this.known);
      const plan = previous?.intent.plan ?? integrationDeliveryPlanSchema.parse(await this.target.plan(command, inspected.manifest, publicationPatch,
        { ...(effective?.merged ? { merged: true } : {}), title: summary.title, acceptance: summary.acceptance, deliveredAtMs: this.clock.sample().wallMs }));
      if (!previous) publication = await this.target.lockPublication?.(plan);
      const confirm = await this.confirmation.confirm({ operation: 'deliver-integration', scopeId: command.identity.scopeId,
        commandId: command.commandId, actor, resource: plan.ref,
        from: plan.schemaVersion === 2 ? plan.effectiveBaseCommit : plan.baseCommit, to: plan.commit,
        runId: command.identity.runId, taskId: command.identity.taskId, ...summary,
        ...(files ? { changes: patchChangeDigests(preview.patch, 'forward') } : {}) });
      await authorize(); await assertSessionActive(verified.session, this.sessions, this.clock); await confirm();
      const intent = integrationDeliveryIntentSchema.parse({ schemaVersion: 1, command, manifest: inspected.receipt, patch: preview.receipt, plan, actor });
      const claimed = await this.store.claimDelivery(intent, first);
      if (claimed.delivered) return result(claimed);
      await this.candidate.verify(inspected.manifest, preview.patch);
      await this.assertObservation(inspected.manifest, preview.patch);
      await authorize(); await assertSessionActive(verified.session, this.sessions, this.clock);
      await confirm();
      const setAside = await this.target.publish(plan, inspected.manifest, publicationPatch);
      return result(await this.store.finishDelivery(intent), setAside);
    } finally { publication?.release(); }
  }
}
