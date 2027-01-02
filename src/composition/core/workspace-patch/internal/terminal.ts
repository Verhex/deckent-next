import { resolve } from 'node:path';
import { isCodedError, ErrorRegistry, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { askCurrent, RunPolicyAuthorization, verificationRunsOf, type DeliveryRecoveryRequest, resolveDeliveryRecovery, inspectDeliveryCommand, queueDeliveryCommandId } from '#engine/index.js';
import { reversedDeliveries, openSqliteInventoryReader, type GitWorkingTreeDelivery, GitIntegrationDelivery, resolveGitWorkTarget, localPrincipalChannel, localPrincipalPeer } from '#adapters/index.js';
import type { AskedDelivery, AuthorityWitness, DeliveryAskPort, EffectAnswer, EffectConfirmation, EffectConfirmationView, IntegrationDeliveryCommand, IntegrationAdoptionCommand, IntegrationRollbackCommand, WorkingTreeRollbackCommand } from '#engine/index.js';
import { type ReferenceTarget, deliverWorkspaceIntegrationWithConfirmation, rollbackWorkingTreeDeliveryWithConfirmation } from './delivery.js';
import { adoptWorkspaceIntegrationWithConfirmation, rollbackWorkspaceIntegrationWithConfirmation } from './adoption.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { workspacePatchContext } from './configured.js';
import { checkConfiguredWorkspaceIntegration, inspectConfiguredWorkspaceIntegration } from './integration.js';

// Receipt replay and verified reconciliation happen before the delivery application requests publication authority.
const refuseReservedDeliveryPublication = async () => { throw ErrorRegistry.createError('CLI_TASK_DELIVERY_COMMAND_ID_RESERVED'); };
const reservedDeliveryConfirmation: EffectConfirmation = { assertAvailable: refuseReservedDeliveryPublication, confirm: refuseReservedDeliveryPublication };

/** Only the trusted CLI/Terminal composition calls this. The answer function is local surface I/O,
 * never a command field. Neither the exported SDK producers nor MCP install this capability.
 * `person` (M1, owner 618/691): the host's witness — a controlling terminal and none of the installation's AI-agent or CI markers. */
export function verifiedDeliveryConfirmation(answer: (view: EffectConfirmationView) => Promise<EffectAnswer>, person: AuthorityWitness): EffectConfirmation {
  const assertAvailable = async () => {
    if (localPrincipalChannel() === 'mcp' || localPrincipalPeer() || !await person.attest()) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED');
  };
  return { assertAvailable, async confirm(view) {
    await assertAvailable();
    const said = await answer(view);
    if (said !== 'yes') throw ErrorRegistry.createError(said === 'no' ? 'DELIVERY_CONFIRMATION_DECLINED' : 'DELIVERY_CONFIRMATION_UNANSWERED');
    await assertAvailable(); return assertAvailable;
  } };
}
// These commands run locally to completion. Only this binding may use journal absence after the call has ended.
async function readDelivery(root: string, identity: AttemptIdentity, options: ConfigLoadOptions, binding: string,
  command?: IntegrationDeliveryCommand | IntegrationAdoptionCommand) {
  const c = await workspacePatchContext(root, identity, { ...options, force: true, heal: false }, false, 'read', true, 'require', binding);
  await c.authorization.authorizeIdentity(command?.schemaVersion === 2 ? 'adopt-integration' : 'deliver-integration', identity, c.principal);
  const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { return await inspectDeliveryCommand(store, identity, c.principal, command, command ? undefined : await reversedDeliveries(await c.path(), c.config, identity)); } finally { store.close(); }
}
/** The Runs the adoption step may offer for this delivery; each is still read under its own grants. */
async function verificationRunIds(root: string, identity: AttemptIdentity, deliveryCommandId: string, limit: number, options: ConfigLoadOptions, binding?: string) {
  const c = await workspacePatchContext(root, identity, { ...options, force: true, heal: false }, false, 'read', true, 'require', binding);
  await c.authorization.authorizeIdentity('adopt-integration', identity, c.principal);
  const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try {
    const readable = await new RunPolicyAuthorization(c.policy).inspectionSet(identity.scopeId, c.principal).catch((error: unknown) => {
      if (isCodedError(error, 'POLICY_DENIED') || isCodedError(error, 'POLICY_APPROVAL_UNSUPPORTED')) return { allowByDefault: false, exceptions: [] }; throw error; });
    return await verificationRunsOf(store, identity, deliveryCommandId, limit, readable);
  } finally { store.close(); }
}
/** `ask`: the service's record that this person is asked about the part. `card` cannot be drawn for a delivery or adoption without what it returned; a rollback asks about no delivery. */
export function interactiveDeliveryHandlers(answer: (view: EffectConfirmationView) => Promise<EffectAnswer>, person: AuthorityWitness, ask: DeliveryAskPort) {
  const witness = verifiedDeliveryConfirmation(answer, person);
  const card = async (view: EffectConfirmationView, asked: AskedDelivery | 'rollback') => {
    if (asked === 'rollback') return witness.confirm(view);
    try {
      const guard = await witness.confirm(asked.carries ? { ...view, carries: asked.carries } : view);
      // The guard runs right before the claim and the effect: the record is read again last, and anything other than what the card said needs the current card.
      const last = async () => { if (JSON.stringify((await recorded(asked)).carries) !== JSON.stringify(asked.carries)) throw ErrorRegistry.createError('DELIVERY_CARD_CHANGED'); };
      return !asked.permit ? guard : Object.assign(async () => { await guard(); await last(); }, { last });
    }
    catch (error) { if (asked.permit && isCodedError(error, 'DELIVERY_CONFIRMATION_DECLINED')) await ask.decline(asked); throw error; } // the no is kept like one on any other card; a card without an answer keeps nothing
  };
  const recorded = async (identity: Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId'>): Promise<AskedDelivery> => {
    const result = await ask(identity, 'person');
    if (result.state !== 'asked') throw ErrorRegistry.createError('DELIVERY_UNDER_PERMIT');
    return result.asked;
  };
  const port = (root: string, input: IntegrationDeliveryCommand | IntegrationAdoptionCommand | IntegrationRollbackCommand | WorkingTreeRollbackCommand, options: ConfigLoadOptions): EffectConfirmation => ({
    assertAvailable: witness.assertAvailable,
    async confirm(view) {
      await witness.assertAvailable();
      if (view.operation === 'rollback-working-tree') return card(view, 'rollback'); // L1c: the card names the files going back; no commit or branch moves
      const c = await workspacePatchContext(root, input.identity, options, false, 'read');
      if (!c.config.execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
      const git = { ...c.config.execution.git, ...(await resolveGitWorkTarget(resolve(root), c.config.execution, c.layout)).git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') };
      const candidate = 'integrationCommandId' in input ? (await inspectConfiguredWorkspaceIntegration(root, { schemaVersion: 1, identity: input.identity, commandId: input.integrationCommandId }, options)).manifest : null;
      const asked = view.operation === 'rollback-integration' ? 'rollback' as const : await recorded(input.identity);
      // The private commit includes inherited files. Only the writer's effective change belongs on the files card.
      if (view.operation === 'deliver-integration' && view.changes) return card(view, asked);
      return card({ ...view, ...await new GitIntegrationDelivery(candidate ? { ...git, sourceRoot: candidate.workspace } : git).describe(view.from, view.to) }, asked);
    },
  });
  async function reconcileDelivery(root: string, request: DeliveryRecoveryRequest, options: ConfigLoadOptions) {
    await witness.assertAvailable();
    const { scopeId, commandId } = request;
    const fresh = { ...options, force: true, heal: false };
    const c = await loadConfiguredScopeContext(root, scopeId, fresh, 'read', undefined, undefined, 'require');
    const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    let original;
    try {
      original = await resolveDeliveryRecovery(store, request, c.principal);
      if (original.state !== 'found') return original;
    } catch (error) {
      if (isCodedError(error, 'PATCH_CORRUPT') || isCodedError(error, 'PATCH_CONFLICT')) return { state: 'missing' } as const;
      throw error;
    } finally { store.close(); }
    await witness.assertAvailable();
    const { command, plan: { ref, commit } } = original;
    let reference: ReferenceTarget | undefined, files: GitWorkingTreeDelivery | undefined;
    try {
      // No confirmation capability: the application can only replay or finish an already verified effect.
      const result = await deliverWorkspaceIntegrationWithConfirmation(root, command, fresh, undefined, c.runControlBinding(), value => { if ('repo' in value) reference = value; else files = value; });
      return { state: 'completed', ref: result.plan.ref, commit: result.plan.commit, commandId, application: result.application } as const;
    } catch (error) {
      const busy = (cause: unknown) => isCodedError(cause, 'PATCH_CONFLICT') && cause.params?.['reason'] === 'publication-busy';
      let publisherBusy = busy(error);
      if (files && isCodedError(error, 'DELIVERY_INTERACTIVE_REQUIRED') && !queueDeliveryCommandId.hasReservedPrefix(commandId)) {
        const { effective } = await checkConfiguredWorkspaceIntegration(root, command.identity, fresh);
        if (effective && await files.remaining(original.plan, effective)) {
          await witness.assertAvailable();
          return { state: 'remaining', candidateCommandId: command.integrationCommandId } as const;
        }
      }
      // Only the unconfirmed application's refusal after a missing ref allows this second, read-only probe.
      if (reference && isCodedError(error, 'DELIVERY_INTERACTIVE_REQUIRED') && !queueDeliveryCommandId.hasReservedPrefix(commandId)
        && await reference.target.publicationAbsent(original.plan).catch(cause => { publisherBusy = busy(cause); return false; })) {
        await witness.assertAvailable();
        return { state: 'unpublished', candidateCommandId: command.integrationCommandId } as const;
      }
      if (['DELIVERY_INTERACTIVE_REQUIRED', 'PATCH_CONFLICT', 'PATCH_UNAVAILABLE', 'PATCH_UNSAFE', 'PATCH_LIMIT',
        'WORKSPACE_GIT_FAILED', 'WORKSPACE_UNSAFE', 'WORK_TARGET_CHANGED', 'WORK_TARGET_PATH_INVALID', 'WORK_TARGET_UNSAFE',
        'WORK_TARGET_NOT_WORKTREE', 'WORK_TARGET_BASE_MISSING'].some(code => isCodedError(error, code)))
        return { state: 'unknown', ...(publisherBusy ? { publisherBusy } : {}), ...(reference ? { expected: { repo: reference.repo, ref, commit } } : {}) } as const;
      throw error;
    }
  }
  return { readDelivery, reconcileDelivery, verificationRunIds, assertAvailable: witness.assertAvailable, // TESLIM-PENCERESI: the terminal window refuses a non-verified session before preparing a candidate.
    deliver: (root: string, input: IntegrationDeliveryCommand, options: ConfigLoadOptions, binding?: string) => askCurrent(() => deliverWorkspaceIntegrationWithConfirmation(root, input, options,
      queueDeliveryCommandId.hasReservedPrefix(input.commandId) ? reservedDeliveryConfirmation : port(root, input, options), binding)),
    adopt: (root: string, input: IntegrationAdoptionCommand, options: ConfigLoadOptions, binding?: string) => askCurrent(() => adoptWorkspaceIntegrationWithConfirmation(root, input, options, port(root, input, options), binding)),
    rollback: (root: string, input: IntegrationRollbackCommand, options: ConfigLoadOptions) => rollbackWorkspaceIntegrationWithConfirmation(root, input, options, port(root, input, options)),
    rollbackFiles: (root: string, input: WorkingTreeRollbackCommand, options: ConfigLoadOptions) => rollbackWorkingTreeDeliveryWithConfirmation(root, input, options, port(root, input, options)),
  };
}
