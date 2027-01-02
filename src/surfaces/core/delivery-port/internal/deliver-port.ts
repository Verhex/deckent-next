import { isCodedError, optionalField, loadConfig, patchBody, ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
import type { TargetPermissionHost } from '#surfaces/core/cli-human/index.js';
import type { CliBaseContext } from '#surfaces/core/cli-kit/index.js';
import { sameAttemptIdentity, type AttemptIdentity } from '#domain/index.js';
import { type DeliveryAskPort, type DeliveryDecline, type EffectAnswer, deliveryVerificationPlan, workingTreeSource, patchChangeDigests, type DeliverySummaryRequest, type IntegrationAdoptionCommand, type IntegrationCommand, type DeliveryRecoveryRequest, type IntegrationDeliveryCommand, type QueueConsent, type QueueQuery,
  type QueueSubmitClient, type RunQuery, type RunView, type TargetBatchExecution, type TargetQueueView, type WorkspaceAdoptionApplication, type WorkspaceDeliveryApplication,
  type WorkspaceIntegrationApplication, type WorkspacePatch } from '#engine/index.js';
import { queueSummaryRequest, readConsentSummaries, DELIVERY_RENDER_LIMITS, type DeliverySummaryReader } from '#surfaces/core/delivery-summary/index.js';
import type { InventoryQueryHandler } from '#surfaces/core/monitor/index.js';
import { awaitingDeliveryTargets, deliveredTargets, exactReceiptId, type DeliveryTarget, type LocalCommand, type CommandStatus, queueConfigRefusal, ticketOf, type CommandRecord, type DeliveryAnswer, type QueueSend, type DeliveryFileDiff, type DeliveryFileStat, type TerminalDeliveryPort, type VerificationCandidate } from './contract.js';
import PORT from './deliver-port.json' with { type: 'json' };

/** The handlers the delivery port reads (KG9 F3: one Ink-free delivery-port unit): the terminal's launch context and the `task` command's context both satisfy it. */
export interface DeliveryPortHost extends TargetPermissionHost, Pick<CliBaseContext, 'gitDeliveryPermission'> {
  inspectInventory?: InventoryQueryHandler;
  inspectRun?: (root: string, query: RunQuery, options: ConfigLoadOptions) => Promise<Readonly<{ run: RunView | null }>>;
  previewWorkspacePatch?: (root: string, identity: AttemptIdentity, options: ConfigLoadOptions) => Promise<Readonly<{ patch: WorkspacePatch; receipt?: { digest: string }; binding?: string }>>;
  checkWorkspaceIntegration?: (root: string, identity: AttemptIdentity, options: ConfigLoadOptions) => ReturnType<WorkspaceIntegrationApplication['check']>;
  prepareWorkspaceIntegration?: (root: string, command: IntegrationCommand, options: ConfigLoadOptions) => ReturnType<WorkspaceIntegrationApplication['prepare']>;
  renderUnifiedDiff?: (path: string, before: string | null, after: string | null) => string;
  /** Installed only by the trusted CLI composition (never SDK/MCP); the answer is this terminal's delivery window. */
  interactiveDelivery?: (answer: DeliveryAnswer) => Readonly<{ assertAvailable(): Promise<void>;
    reconcileDelivery?(root: string, request: DeliveryRecoveryRequest, options: ConfigLoadOptions): ReturnType<NonNullable<TerminalDeliveryPort['reconcile']>>;
    readDelivery?(root: string, identity: AttemptIdentity, options: ConfigLoadOptions, binding: string, command?: LocalCommand): Promise<CommandStatus | undefined>;
    /** The newest Runs that started on the delivered commit, at most `limit`: the only ones an adoption can take as its verification. */
    verificationRunIds?(root: string, identity: AttemptIdentity, deliveryCommandId: string, limit: number, options: ConfigLoadOptions, binding?: string): Promise<readonly string[]>;
    deliver(root: string, command: IntegrationDeliveryCommand, options: ConfigLoadOptions, binding?: string): ReturnType<WorkspaceDeliveryApplication['deliver']>;
    adopt(root: string, command: IntegrationAdoptionCommand, options: ConfigLoadOptions, binding?: string): ReturnType<WorkspaceAdoptionApplication['adopt']> }>;
  /** The service's record before a delivery question (owner 373); without it there is no delivery surface. */
  askDelivery?: DeliveryAskPort;
  sensitiveDelivery?: import('#engine/index.js').SensitiveDelivery;
  deliveryQueue?: QueueSubmitClient;
  confirmDeliveryQueue?: (query: QueueQuery, ask: (view: Omit<QueueConsent, 'capability'>) => Promise<EffectAnswer>) => Promise<TargetBatchExecution>;
  /** TESLIM-KARTI-OZET: each delivery card's summary, read under the person's grants; absent = cards show no summary. */
  describeDeliverySummaries?: DeliverySummaryReader;
  /** Whether the service may run this part's work again by itself after a conflict, from the sealed Run; absent = not known. */
  workRunsAgain?: (root: string, part: Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId'>, options: ConfigLoadOptions) => Promise<boolean>;
  changeDeliveryDismissal?: (root: string, input: Readonly<{ scopeId: string; runId: string; taskId: string; attemptId: string; action: 'dismiss' | 'restore' }>, options: ConfigLoadOptions) => Promise<void>;
}

/** Sets a result aside or brings it back. A set-aside part of a job with a permit also leaves the queue at once; a service that cannot be reached now does it on its
 * next turn. The answer says whether its delivery had already started. */
export async function changeDismissal(context: Pick<DeliveryPortHost, 'askDelivery' | 'changeDeliveryDismissal'>, root: string, identity: Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId' | 'attemptId'>, action: 'dismiss' | 'restore',
  options: ConfigLoadOptions): Promise<DeliveryDecline> {
  const { scopeId, runId, taskId, attemptId } = identity;
  if (!context.changeDeliveryDismissal) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  await context.changeDeliveryDismissal(root, { scopeId, runId, taskId, attemptId, action }, options);
  return action === 'dismiss' && context.askDelivery ? context.askDelivery.decline({ scopeId, runId, taskId }).catch(() => 'none' as const) : 'none';
}

/** The receipt's exact attempt, otherwise the newest recorded attempt of a Run's task (the identity `deckent task … --run --task` resolves); never guessed from a Run view. */
export async function resolveLatestAttempt(inspectInventory: InventoryQueryHandler, root: string, scopeId: string, runId: string, taskId: string,
  options: ConfigLoadOptions, attemptId?: string): Promise<AttemptIdentity> {
  let best: AttemptIdentity | undefined, after: string | null = null;
  do {
    const { page } = await inspectInventory(root, { schemaVersion: 1, scopeId, after }, options);
    for (const { identity } of page.entries) if (identity.runId === runId && identity.taskId === taskId && (!attemptId || identity.attemptId === attemptId) && (!best || identity.generation > best.generation)) best = identity;
    after = page.nextAfter;
  } while (after !== null);
  if (!best) throw ErrorRegistry.createError('ATTEMPT_NOT_FOUND', { params: { run: runId, task: taskId } });
  return best;
}

/** `deckent task patch-preview --stat`: per-file added/removed lines from the same unified diff the CLI prints (no source read here). */
export function patchStat(changes: WorkspacePatch['changes'], render: (path: string, before: string | null, after: string | null) => string):
  Readonly<{ files: readonly DeliveryFileStat[]; added: number; removed: number }> {
  let added = 0, removed = 0;
  const files = changes.map(change => {
    const lines = patchBody(change, render).body.split('\n').slice(2).filter(line => !line.startsWith('@@'));
    const plus = lines.filter(line => line.startsWith('+')).length, minus = lines.filter(line => line.startsWith('-')).length;
    added += plus; removed += minus;
    return Object.freeze({ path: change.path, added: plus, removed: minus });
  });
  return Object.freeze({ files: Object.freeze(files), added, removed });
}

/**
 * Bounded per-file diff bodies of the same patch (read-only): the CLI's own renderer, never a second diff. A file whose text holds a NUL byte, or
 * whose sides exceed the byte bound, or that lies beyond the file bound carries a typed reason instead of a body (the renderer is not run on it);
 * a long body is cut at the line bound with the hidden count. A mode-only change shows its mode line.
 */
export function patchDiffs(changes: WorkspacePatch['changes'], render: (path: string, before: string | null, after: string | null) => string): readonly DeliveryFileDiff[] {
  const bytes = (text: string | undefined) => text === undefined ? 0 : Buffer.byteLength(text);
  return Object.freeze(changes.map((change, index) => {
    const none = (unavailable: 'binary' | 'too-large') => Object.freeze({ path: change.path, lines: Object.freeze([]), hidden: 0, unavailable });
    if ([change.before?.text, change.after?.text].some(text => text?.includes('\0'))) return none('binary');
    if (index >= PORT.maxDiffFiles || bytes(change.before?.text) > PORT.maxDiffBytesPerFile || bytes(change.after?.text) > PORT.maxDiffBytesPerFile) return none('too-large');
    const { body, mode } = patchBody(change, render), lines = [...body.split('\n').slice(2), ...(mode ? [mode] : [])];
    return Object.freeze({ path: change.path, lines: Object.freeze(lines.slice(0, PORT.maxDiffLinesPerFile)), hidden: Math.max(0, lines.length - PORT.maxDiffLinesPerFile), unavailable: null });
  }));
}
// The selector uses the authorized Run history. A local direct send also checks the journal before allocating a new ID.
function deliveryChecks(root: string, options: ConfigLoadOptions, inspectRun: DeliveryPortHost['inspectRun'], interactiveDelivery: NonNullable<DeliveryPortHost['interactiveDelivery']>) {
  const { readDelivery: read, reconcileDelivery } = interactiveDelivery(async () => 'closed');
  /** What the Run offers for this part now; the caller compares it with what the person was shown, or shows it. */
  const currentSelection = async (target: DeliveryTarget, { scopeId, runId, taskId }: Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId'>): Promise<DeliveryTarget> => {
    const run = (await inspectRun?.(root, { schemaVersion: 1, scopeId, runId }, options))?.run;
    const select = target.delivered ? deliveredTargets : awaitingDeliveryTargets;
    const current = run && run.scopeId === scopeId && run.runId === runId && select([run], target.title).find(row => row.taskId === taskId);
    if (!current || current.unavailableId || current.setAside) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
    return current;
  };
  const checkSelection = async (identity: AttemptIdentity, target: DeliveryTarget) => {
    const { attemptId } = identity, current = await currentSelection(target, identity);
    if (current.attemptId !== attemptId || target.attemptId !== undefined && target.attemptId !== attemptId ||
      current.delivered?.commandId !== target.delivered?.commandId || current.delivered?.commit !== target.delivered?.commit ||
      current.afterRollback !== target.afterRollback || current.candidateCommandId !== target.candidateCommandId) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
  };
  const checkFresh: NonNullable<TerminalDeliveryPort['checkFresh']> = async ({ identity, target, binding, queueTarget, workingTree }) => {
    if (target.retry) {
      const { scopeId, runId, taskId, attemptId } = target.retry;
      const result = await reconcileDelivery?.(root, target.retry, options);
      if (!binding || queueTarget || identity.scopeId !== scopeId || identity.runId !== runId || identity.taskId !== taskId || identity.attemptId !== attemptId
        || result?.state !== (workingTree ? 'remaining' : 'unpublished') || result.candidateCommandId !== target.candidateCommandId) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
      return;
    }
    await checkSelection(identity, target);
    if (!read || queueTarget || target.delivered) return;
    if (!binding) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
    await read(root, identity, options, binding);
  };
  return { read, reconcileDelivery, checkFresh, checkSelection, currentSelection };
}

/**
 * TESLIM-PENCERESI: the delivery window's port over the CLI's own handlers — inventory, patch preview, integration check and prepare, and
 * the trusted composition's verified-terminal delivery/adoption. Absent (no `/deliver`, no window) unless every handler is bound.
 */
export function terminalDeliveryPort(root: string, context: DeliveryPortHost, options: ConfigLoadOptions): TerminalDeliveryPort | undefined {
  const { inspectInventory, previewWorkspacePatch, checkWorkspaceIntegration, prepareWorkspaceIntegration, renderUnifiedDiff, interactiveDelivery, inspectRun, askDelivery } = context;
  if (!inspectInventory || !previewWorkspacePatch || !checkWorkspaceIntegration || !prepareWorkspaceIntegration || !renderUnifiedDiff || !interactiveDelivery || !askDelivery) return undefined;
  // TESLIM-KARTI-OZET: summaries are a view under the person's grants; a failed read shows as "not available" and never blocks a card.
  const describe = context.describeDeliverySummaries, summaries = async (requests: readonly DeliverySummaryRequest[]) =>
    describe ? await describe(root, requests, options).catch(() => requests.map(() => null)) : [];
  const { read, reconcileDelivery, checkFresh, checkSelection, currentSelection } = deliveryChecks(root, options, inspectRun, interactiveDelivery);
  const runsAgain = context.workRunsAgain;
  const queue = context.deliveryQueue && context.confirmDeliveryQueue ? {
    ...(runsAgain ? { async runsAgain({ scopeId, runId, taskId }: DeliveryTarget) { return (await loadConfig(root, { ...options, force: true })).targetQueue.reattempts > 0 && runsAgain(root, { scopeId, runId, taskId }, options); } } : {}),
    async reattempt() { const config = await loadConfig(root, { ...options, force: true }); return Boolean(config.execution?.workTargets?.targets[0]) && config.targetQueue.reattempts > 0; },
    // BeUser DR2-06/08: what configuration alone shows the queue would refuse (a missing work target, a protected or not allow-listed branch).
    async blocked() {
      const execution = (await loadConfig(root, { ...options, force: true })).execution;
      return execution?.workTargets?.targets[0] ? queueConfigRefusal(execution) : ErrorRegistry.createError('QUEUE_WORK_TARGET_REQUIRED');
    },
    async currentRequest(target: DeliveryTarget) {
      const config = await loadConfig(root, { ...options, force: true }), refusal = queueConfigRefusal(config.execution);
      if (refusal) throw refusal;
      const ref = config.execution?.workTargets?.targets[0]?.baseRef;
      if (!ref) throw ErrorRegistry.createError('QUEUE_WORK_TARGET_REQUIRED');
      const identity = await resolveLatestAttempt(inspectInventory, root, target.scopeId, target.runId, target.taskId, options);
      if (read) await checkSelection(identity, target);
      return Object.freeze({ identity, target: ref, reattempt: config.targetQueue.reattempts > 0 });
    },
    async prepareCurrent(target: DeliveryTarget, commandId: string, send?: QueueSend) {
      const request = send?.request ?? await this.currentRequest(target);
      if (send?.expected && (!sameAttemptIdentity(request.identity, send.expected.identity) || request.target !== send.expected.target ||
        request.reattempt !== send.expected.reattempt)) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
      if (send?.active?.() === false) throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED');
      await interactiveDelivery(async () => 'closed').assertAvailable();
      if (send?.active?.() === false) throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED');
      send?.sent?.(request);
      try {
        const ticket = await context.deliveryQueue!.enqueueTargetQueue({ schemaVersion: 1, commandId, identity: request.identity, target: { kind: 'git-ref', id: request.target },
          ...(request.reattempt ? { deliveryIntent: 'service-reattempt' as const } : {}) });
        if (!ticketOf(ticket, ticket.commandId, request)) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
        return ticket;
      } catch (error) {
        // DW (owner 11-30): BUSY is refused at the service's admission before the operation starts (service-lifecycle.ts admitBounded, runtime-service
        // server.ts), and the client retries only BUSY, so a final BUSY means no attempt of this request was accepted (runtime client.ts busyRetrying).
        if (!send?.request && isCodedError(error, 'RUNTIME_SERVICE_BUSY')) send?.unaccepted?.();
        throw error;
      }
    },
    async inspect(scopeId: string, commandId: string, signal?: AbortSignal) { return (await context.deliveryQueue!.inspectTargetQueue({ schemaVersion: 1, scopeId, commandId }, signal)).record; },
    async behind(view: TargetQueueView) {
      if (view.position === null) return false; // one bounded read, never the whole history: what it does not show is not claimed
      const limit = (await loadConfig(root, { ...options, force: true })).targetQueue.perTarget;
      const { records } = await context.deliveryQueue!.listTargetQueue({ schemaVersion: 1, scopeId: view.identity.scopeId, after: null, limit });
      return records.some(row => row.target.id === view.target.id && row.position !== null && row.position > view.position!);
    },
    confirm(scopeId: string, commandId: string, ask: Parameters<NonNullable<TerminalDeliveryPort['queue']>['confirm']>[2]) {
      return context.confirmDeliveryQueue!({ schemaVersion: 1, scopeId, commandId }, async view => ask(view, describe ? await readConsentSummaries(view,
        async id => (await context.deliveryQueue!.inspectTargetQueue({ schemaVersion: 1, scopeId, commandId: id })).record, summaries) : []));
    },
    ...(describe ? { async summary(view: TargetQueueView) { return (await summaries([queueSummaryRequest(view, DELIVERY_RENDER_LIMITS.cardTopPaths)]))[0] ?? null; } } : {}),
  } : undefined;
  // BeUser M-33: set a result aside or bring it back on the latest attempt (the person card and its witness live in the composition).
  const dismiss = context.changeDeliveryDismissal ? async (target: DeliveryTarget, action: 'dismiss' | 'restore') => {
    const identity = await resolveLatestAttempt(inspectInventory, root, target.scopeId, target.runId, target.taskId, options);
    return changeDismissal(context, root, identity, action, options);
  } : undefined;
  // DW (owner 11-30): what the Run view lists for one command of the task's bound Attempt, only as applied under exactly this kind, command id and Attempt.
  // The view is filtered (permission, revision, another bound Attempt), so it is shown to the person and never settles or releases a command.
  const record = inspectRun ? async (identity: AttemptIdentity, kind: 'delivery' | 'adoption', commandId: string): Promise<CommandRecord | null> => {
    const brief = (await inspectRun(root, { schemaVersion: 1, scopeId: identity.scopeId, runId: identity.runId }, options)).run?.tasks.find(task => task.id === identity.taskId)?.resultBrief;
    const delivery = brief?.attemptId === identity.attemptId ? brief.runDelivery : null, state = kind === 'delivery' ? 'delivered' : 'adopted';
    const receipt = delivery ? [delivery, ...delivery.receipts ?? []].find(value => value.commandId === commandId && value.state === state) : undefined;
    return receipt?.commit && receipt.targetRef ? Object.freeze({ ref: receipt.targetRef, commit: receipt.commit }) : null;
  } : undefined;
  const allow = context.allowAdoptionTarget;
  function permission(execution: Awaited<ReturnType<typeof loadConfig>>['execution'], files: boolean) {
    if (!allow || !execution || files && execution.deliveryMode === 'working-tree') return {};
    const base = execution.workTargets?.targets[0]?.baseRef;
    if (base ? execution.adoption.targets.includes(base) : execution.adoption.targets.length) return {};
    return { permissionTarget: base ?? PORT.suggestedBranch };
  }
  return { ...(context.sensitiveDelivery ? { sensitiveDelivery: context.sensitiveDelivery } : {}), ask: ({ scopeId, runId, taskId }, how) => askDelivery({ scopeId, runId, taskId }, how), async decline({ scopeId, runId, taskId }, shown) {
    const part = { scopeId, runId, taskId };
    if (!shown) return askDelivery.decline(part);
    if ('commandId' in shown) return askDelivery.decline(part, { commandId: shown.commandId });
    const { identity, outputDigest, queueTarget, asked: { targetKey } } = shown;
    if (!targetKey || !outputDigest || !queueTarget) throw ErrorRegistry.createError('DELIVERY_CARD_CHANGED');
    return askDelivery.decline(part, { identity, outputDigest, targetKey, target: queueTarget });
  }, ...(allow ? { allowTarget: (ref, scope, ask) => allow(root, options, ref, scope, ask) } : {}), checkFresh, ...(inspectRun ? { reselect: target => currentSelection(target, target) } : {}), ...(queue ? { queue } : {}), ...(dismiss ? { dismiss } : {}), ...(record ? { record } : {}),
    ...(reconcileDelivery ? { reconcile: request => reconcileDelivery(root, request, options) } : {}),
    ...(read ? { async status({ identity, binding }, command) {
      const source = command.schemaVersion === 1 ? command.integrationCommandId : command.deliveryCommandId;
      if (!binding || !sameAttemptIdentity(identity, command.identity) || !exactReceiptId(command.commandId) || !exactReceiptId(source)) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
      const result = await read(root, identity, options, binding, command);
      if (!result) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
      return result;
    } } satisfies Pick<TerminalDeliveryPort, 'status'> : {}),
    async preview(target) {
      const identity = await resolveLatestAttempt(inspectInventory, root, target.scopeId, target.runId, target.taskId, options);
      const preview = await previewWorkspacePatch(root, identity, options);
      // Read-only: the integration check observes the affected files of the current source; a changed base is its typed refusal.
      const checked = await checkWorkspaceIntegration(root, identity, options), patch = checked.effective ?? preview.patch; // one built on parts that are already there: what the yes really changes
      const config = await loadConfig(root, { ...options, force: true }), stat = patchStat(patch.changes, renderUnifiedDiff), diffs = patchDiffs(patch.changes, renderUnifiedDiff), verification = config.execution?.adoption.verification ?? deliveryVerificationPlan(config)?.requirement;
      // The direct path writes a dedicated delivery ref (no target branch yet, no system verification Run); the window lists the files itself.
      const summary = describe ? (await summaries([{ schemaVersion: 1, identity, operation: 'deliver', target: null, verificationRunId: null, topPaths: 0 }]))[0] ?? null : undefined;
      if (config.execution?.workTargets?.targets[0] && !queue) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
      // The card explains cumulative patches. The original scope and risk facts still govern every write.
      const outside = new Set(checked.scope.status === 'out-of-scope' ? checked.scope.outOfScope : []);
      const inherited = checked.scope.mode === 'warn' ? checked.inherited?.filter(row => outside.delete(row.path)) : undefined;
      const cardSummary = inherited?.length && !outside.size && summary?.change.state === 'available' && summary.change.outOfScopeCount === inherited.length
        ? { ...summary, risk: { ...summary.risk, flags: summary.risk.flags.filter(flag => flag !== 'out-of-scope') } } : summary;
      const files = workingTreeSource(preview.patch.source); // R9p/R9n: the Run's own mode; the yes writes these exact before/after contents into the files
      const result = Object.freeze({ target, identity, ...optionalField('binding', preview.binding), ...optionalField('outputDigest', preview.receipt?.digest), ...stat, diffs, ...optionalField('summary', cardSummary), source: checked.observation.source, base: checked.observation.head, proposal: checked.proposal,
        ...(files ? { workingTree: true as const, changes: patchChangeDigests(patch, 'forward') } : {}),
        ...(inherited?.length && { inherited }), outOfScope: [...outside], ...permission(config.execution, files), adoptionTargets: Object.freeze(files ? [] : [...config.execution?.adoption.targets ?? []]),
        verification: verification ? Object.freeze({ kind: verification.kind, required: verification.required }) : null,
        ...(queue && config.execution?.workTargets?.targets[0] ? { queueTarget: config.execution.workTargets.targets[0].baseRef,
          ...(config.targetQueue.reattempts > 0 ? { reattempt: true as const } : {}) } : {}) });
      if (read) await checkFresh(result);
      return result;
    },
    // BeUser M-32: what the worker changed, read from the retained patch alone (no integration check, nothing written).
    async patchOnly(target) {
      const identity = await resolveLatestAttempt(inspectInventory, root, target.scopeId, target.runId, target.taskId, options);
      const { patch, receipt } = await previewWorkspacePatch(root, identity, options);
      const ref = queue && (await loadConfig(root, { ...options, force: true })).execution?.workTargets?.targets[0]?.baseRef;
      return Object.freeze({ target, identity, ...optionalField('outputDigest', receipt?.digest), ...optionalField('queueTarget', ref), ...patchStat(patch.changes, renderUnifiedDiff), diffs: patchDiffs(patch.changes, renderUnifiedDiff), source: '', base: patch.baseCommit,
        proposal: '', outOfScope: [], adoptionTargets: [], verification: null, ...(workingTreeSource(patch.source) ? { workingTree: true as const } : {}) });
    },
    // BeUser M-25/DR2-07: the retained patch binds the delivered Run's mode; an unreadable patch must never guess from today's configuration.
    async previewDelivered(target) { const identity = await resolveLatestAttempt(inspectInventory, root, target.scopeId, target.runId, target.taskId, options), config = await loadConfig(root, { ...options, force: true });
      const { patch, binding } = await previewWorkspacePatch(root, identity, options), bar = config.execution?.adoption.verification ?? deliveryVerificationPlan(config)?.requirement;
      const stat = patchStat(patch.changes, renderUnifiedDiff), files = workingTreeSource(patch.source);
      const result = Object.freeze({ target, identity, ...optionalField('binding', binding), ...stat, source: '', base: '', proposal: '', outOfScope: [], ...permission(config.execution, files), adoptionTargets: Object.freeze(files ? [] : [...config.execution?.adoption.targets ?? []]),
        verification: bar ? Object.freeze({ kind: bar.kind, required: bar.required }) : null, ...(files ? { workingTree: true as const } : {}) });
      if (read) await checkFresh(result);
      return result; },
    async assertAvailable() { await interactiveDelivery(async () => 'closed').assertAvailable(); },
    async deliver(preview, ids, answer, permission, active = () => true) {
      const handlers = interactiveDelivery(answer);
      // A session that is not a verified human terminal is refused before any candidate is prepared.
      await handlers.assertAvailable();
      const candidate = preview.target.candidateCommandId ?? ids.candidate;
      const delivered = await withGitDeliveryPermission(async () => {
        if (!active()) throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED');
        await handlers.assertAvailable();
        if (!active()) throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED');
        if (!preview.target.candidateCommandId) await prepareWorkspaceIntegration(root, { schemaVersion: 1, commandId: candidate, identity: preview.identity, proposal: preview.proposal }, options);
        if (!active()) throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED');
        return handlers.deliver(root, { schemaVersion: 1, commandId: ids.delivery, identity: preview.identity, integrationCommandId: candidate }, options, preview.binding);
      }, context, root, options, permission);
      return Object.freeze({ ref: delivered.plan.ref, commit: delivered.plan.commit, commandId: ids.delivery, setAside: delivered.setAside, application: delivered.application });
    },
    async adopt(preview, delivery, targetRef, commandId, answer, verificationRunId, send) {
      // `task integration-adopt --verification-run`: the verifying kind is the installation's (config, read now; DW: a repeat sends its first send's kind
      // unchanged, the same whole command); the adoption application compares a repeat with its recorded command, and checks a command with no record yet
      // (its Run, kind, commit and bar) against today's configuration.
      const verificationKind = verificationRunId === undefined ? undefined : send?.kind ?? (await loadConfig(root, { ...options, force: true })).execution?.adoption.verification?.kind;
      if (verificationRunId !== undefined && verificationKind === undefined) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
      send?.sent?.(verificationKind);
      const handlers = interactiveDelivery(answer);
      await handlers.assertAvailable();
      const adopted = await handlers.adopt(root, { schemaVersion: 2, commandId, identity: preview.identity, deliveryCommandId: delivery.commandId, targetRef,
        ...(verificationRunId === undefined || verificationKind === undefined ? {} : { verificationRunId, verificationKind }) }, options, preview.binding);
      return Object.freeze({ targetRef: adopted.targetRef, fromCommit: adopted.fromCommit, toCommit: adopted.toCommit, commandId,
        verifiedBy: adopted.status === 'adopted' && adopted.verification.status === 'verified' ? adopted.verification.runId : null });
    },
    async verificationRuns(preview, deliveryCommandId) {
      // Read-only: the Runs that started on the delivered commit, newest first and at most `scanRuns`; a Run qualifies when it has one task of the
      // configured kind and that task is accepted. Profile and criteria are the adoption's checks.
      const config = await loadConfig(root, { ...options, force: true }), plan = deliveryVerificationPlan(config);
      const kind = config.execution?.adoption.verification?.kind ?? plan?.entry.kind;
      if (plan?.needsApproval) return { kind: plan.entry.kind, templateInput: 'missing', runs: [] };
      // Without a configured kind or a Run reader there is nothing to choose from: say why, never "none exists".
      if (kind === undefined) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
      const started = interactiveDelivery(async () => 'closed').verificationRunIds;
      if (!inspectRun || !started) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      const runIds = await started(root, preview.identity, deliveryCommandId, PORT.scanRuns, options, preview.binding), matching: VerificationCandidate[] = [], found: VerificationCandidate[] = [];
      for (const runId of runIds) {
        if (runId === preview.identity.runId) continue;
        // Each Run is read under its own grants; one this person may not read is left out, like in the inventory.
        const run = (await inspectRun(root, { schemaVersion: 1, scopeId: preview.identity.scopeId, runId }, options).catch((error: unknown) => {
          if (isCodedError(error, 'POLICY_DENIED') || isCodedError(error, 'POLICY_APPROVAL_UNSUPPORTED')) return { run: null }; throw error; })).run;
        const task = run?.tasks.length === 1 ? run.tasks[0] : undefined;
        if (!task || task.kind !== kind || task.phase !== 'accepted') continue;
        const link = task.resultBrief?.verificationFor;
        if (link && link !== deliveryCommandId) continue;
        (link ? matching : found).push(Object.freeze({ runId, taskId: task.id }));
      }
      return Object.freeze({ kind, runs: Object.freeze([...matching, ...found]), ...(matching.length ? { preferred: matching[0]!.runId } : {}), ...(plan?.entry.verificationInput ? { templateInput: 'approved' as const } : {}), ...(runIds.length >= PORT.scanRuns ? { capped: PORT.scanRuns } : {}) });
    },
  };
}

/** Retry the same command once, only after the witnessed folder card succeeded. Other unsafe causes are unchanged. */
export async function withGitDeliveryPermission<T>(work: () => Promise<T>, context: Pick<CliBaseContext, 'gitDeliveryPermission'>, root: string, options: ConfigLoadOptions,
  confirm?: (path: string, before: string, after: string, command: string) => Promise<boolean>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (!confirm || !context.gitDeliveryPermission || !isCodedError(error, 'PATCH_UNSAFE') || error.params?.['reason'] !== 'git-directory-write') throw error;
    let yes = false;
    await context.gitDeliveryPermission(root, options, async (...args) => { yes = await confirm(...args); return yes; });
    if (!yes) throw error;
    return work();
  }
}
