import { randomUUID } from 'node:crypto';
import { ErrorRegistry, isCodedError, shellCommand, t, terminalSafeText, type ExitCode, type Locale } from '#platform/index.js';
import type { DeliverySummary, EffectAnswer, EffectConfirmationView, QueueConsent, TargetQueueView } from '#engine/index.js';
import { consentSummaryLines, renderDeliverySummary, ticketSummaryBlock } from '#surfaces/core/delivery-summary/index.js';
import { askedCard, type DeliveryCard, leftTicket, recordedDelivery, submitDelivery, ticketOf, type DeliveryOutcome, type DeliveryPreview, type DeliveryTarget, type TerminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { consentCarriesText, deliveryCardText, deliveryOperationLabel, permitBehindText, permitCarriesText, permitHeldText, permitLeftText, renderQueueConsent, renderQueueExecution, renderQueueStatus } from '#surfaces/core/effect-confirmation/index.js';
import { answerRanOut, formatDuration, requestTargetPermission, directoryPermissionCard, type CliCardRequest } from '#surfaces/core/cli-human/index.js';

/** The person's answer on one card (the CLI card launcher in production): an option id, or null when cancelled. */
export type TaskCardAsk = (request: CliCardRequest) => Promise<string | null>;
/** A card that closed by itself or was left (null) has no answer; `ask` already said when its time ran out. */
const answerOf = (choice: string | null): EffectAnswer => choice === 'yes' || choice === 'no' ? choice : 'closed';
export type TaskDeliveryIo = Readonly<{ locale: Locale; explicitLanguage?: boolean; ask: TaskCardAsk; print: (text: string) => void;
  canPrintExactCommand?: ((command: string) => boolean) | undefined;
  active?: (() => boolean) | undefined; decisionTtlMs?: number | undefined }>;

const yesNo = (locale: Locale) => [{ id: 'yes', label: t('cli.task.menu.yes', {}, locale), role: 'yes' as const }, { id: 'no', label: t('cli.task.menu.no', {}, locale), role: 'no' as const }];

export function verificationStep(identity: DeliveryPreview['identity'], delivery: string, approve: boolean, locale: Locale) {
  const back = shellCommand(['deckent', 'task', 'deliver', '--scope', identity.scopeId, '--run', identity.runId, '--task', identity.taskId]);
  return approve ? t('cli.task.verify.approve', { back }, locale) : t('cli.task.verify.create', {
    command: shellCommand(['deckent', 'run', 'create', '--scope', identity.scopeId, '--verify-delivery', delivery]), back }, locale);
}

function deliveryReconciliationCommand(io: TaskDeliveryIo, identity: DeliveryPreview['identity'],
  { candidate, delivery }: Readonly<{ candidate: string; delivery: string }>): string | undefined {
  const command = shellCommand(['deckent', 'task', 'integration-deliver', '--scope', identity.scopeId, '--run', identity.runId, '--task', identity.taskId,
    '--attempt', identity.attemptId, '--generation', String(identity.generation), '--layout-revision', identity.layoutRevision,
    '--command-id', delivery, '--candidate-command-id', candidate]);
  // A changed D could start a new delivery.
  if (command.includes('[REDACTED]') || terminalSafeText(command) !== command || io.canPrintExactCommand?.(command) === false) return undefined;
  return command;
}

/**
 * The confirmation port's exact card (the same `cli.task.delivery.card` text the plain `task integration-*` commands print), answered on
 * the CLI card: only an explicit yes writes and only an explicit no is a No; Enter alone, Esc, cancellation and silence give no answer (the caller's bounded signal).
 */
export function deliveryConsentCard(view: EffectConfirmationView, locale: Locale, choice?: string): CliCardRequest {
  const [title = deliveryOperationLabel(view.operation, locale), ...body] = deliveryCardText(view, locale, view.files, 0, value => value).split('\n');
  return { title, body: [...body, ...(choice ? [choice] : []), view.operation === 'deliver-integration' ? view.changes ? t('cli.task.menu.confirm.files', { count: view.changes.length }, locale) : t('cli.task.menu.confirm.deliver', { ref: view.resource }, locale)
    : view.operation === 'rollback-working-tree' ? t('cli.task.menu.confirm.restoreFiles', { count: view.files.length }, locale) : t('cli.task.menu.confirm.move', { ref: view.resource }, locale)], explicitDecision: true, options: yesNo(locale) };
}
/** The queue's exact batch card (`queue.confirm.card`, as `task integration-queue-confirm` shows it) on the CLI card; the tickets' summary goes ABOVE its body. */
export function queueConsentCard(view: Omit<QueueConsent, 'capability'>, locale: Locale, summaries: readonly (DeliverySummary | null)[] = []): CliCardRequest {
  const [title = '', ...body] = renderQueueConsent(view, locale).split('\n');
  return { title, body: [...consentCarriesText(view, locale), ...consentSummaryLines(summaries, locale), ...body, view.operation === 'adopt' ? t('cli.task.menu.confirm.move', { ref: view.target.id }, locale)
    : t('cli.task.menu.confirm.deliver', { ref: view.target.id }, locale)], explicitDecision: true, options: yesNo(locale) };
}

/** What the person sees before choosing: changed files, base and source, scope warning, and where the patch goes (queue or adoption targets). */
function previewCard(preview: DeliveryCard, locale: Locale): CliCardRequest {
  const { identity } = preview;
  const diffBody = preview.diffs?.flatMap(file => [file.path,
    ...(file.unavailable === 'binary' ? [t('cli.task.deliver.binary', {}, locale)] : file.unavailable === 'too-large' ? [t('cli.task.deliver.large', {}, locale)]
      : file.lines.length ? file.lines : [t('terminal.delivery.diffEmpty', {}, locale)]),
    ...(file.hidden ? [t('terminal.delivery.diffHidden', { count: file.hidden }, locale)] : [])]);
  return { title: t('cli.task.menu.deliver.title', { task: preview.target.taskId, title: preview.target.title }, locale), explicitDecision: true,
    ...(preview.queueTarget ? { recordNo: true as const, hints: t('terminal.delivery.queueHints', {}, locale) + (diffBody?.length ? ' · ' + t('cli.task.deliver.showDiff', {}, locale) : '') } : {}),
    ...(diffBody?.length ? { diffBody } : {}), body: [
    ...permitCarriesText(preview.asked.carries, locale),
    t('cli.task.deliver.identity', { scope: identity.scopeId, run: identity.runId, task: identity.taskId, attempt: identity.attemptId, generation: identity.generation }, locale),
    ...(preview.asked.reason ? [permitHeldText(preview.asked.reason, locale)] : []), ...(preview.asked.after ? [permitBehindText(preview.asked.after, true, locale)] : []),
    t('cli.task.deliver.proposal', { proposal: preview.proposal, candidate: preview.target.candidateCommandId ?? '-' }, locale),
    t('cli.task.patch.stat.summary', { count: preview.files.length, added: preview.added, removed: preview.removed }, locale),
    ...preview.files.map(file => `${file.path} | +${file.added} -${file.removed}`),
    t('cli.task.menu.deliver.base', { base: preview.base, source: preview.source }, locale),
    ...preview.inherited?.map(row => t('delivery.inherited', row, locale)) ?? [],
    ...(preview.outOfScope.length ? [t('cli.task.menu.deliver.outOfScope', { count: preview.outOfScope.length, paths: preview.outOfScope.join(', ') }, locale)] : []),
    // TESLIM-KARTI-OZET: what the worker claims, what acceptance rests on, model and risk (the card above already names the files).
    ...(preview.summary ? renderDeliverySummary(preview.summary, locale, { omit: ['title', 'operation', 'change', ...preview.workingTree || preview.queueTarget ? ['actions' as const] : []] }) : ticketSummaryBlock(null, undefined, locale)),
    preview.queueTarget ? t('cli.task.menu.deliver.queue', { target: preview.queueTarget }, locale)
      : preview.workingTree ? t('terminal.delivery.whereFiles', {}, locale) : t('terminal.delivery.where', {}, locale),
    ...(preview.reattempt ? [t('terminal.delivery.reattempt', {}, locale)] : []),
  ], options: yesNo(locale) };
}

/**
 * `deckent task` delivery on a person's terminal: the same port and applications as the terminal's `/deliver` window (TESLIM-PENCERESI),
 * never a second chain. Preview (read-only) → the person's choice → with a queue target, enqueue and the exact batch card; otherwise
 * candidate + delivery behind the confirmation port's own card, then an optional adoption (target, verification Run, its own card).
 * The applications re-check authority and the effect. A refusal of a later card preserves any earlier settled step.
 */
export async function deliverTask(port: TerminalDeliveryPort, target: DeliveryTarget, io: TaskDeliveryIo): Promise<void | ExitCode> {
  const { locale, print, active = () => true } = io;
  let permitted = false;
  const ask: TaskCardAsk = async request => {
    if (!active()) return null;
    await port.assertAvailable();
    const since = performance.now(), choice = await io.ask(request);
    if (permitted && choice === null && active() && io.decisionTtlMs !== undefined && answerRanOut(since, io.decisionTtlMs)) print(t('cli.permit.unanswered', { duration: formatDuration(io.decisionTtlMs, locale) }, locale));
    if (!active()) return null;
    if (choice !== null) await port.assertAvailable();
    return active() ? choice : null;
  };
  let verificationChoice: string | undefined;
  const answer = async (view: EffectConfirmationView) => answerOf(await ask(deliveryConsentCard(view, locale, verificationChoice)));
  await port.assertAvailable();
  if (target.recovery) {
    const request = target.recovery;
    const title = t('cli.task.deliver.pending', { scope: target.scopeId, run: target.runId, task: target.taskId,
      delivery: typeof request === 'string' ? '—' : request.commandId }, locale);
    print(title);
    if (typeof request === 'string' || !port.reconcile) {
      if (!port.reconcile) print(t('cli.task.deliver.reconcileActorUnknown', {}, locale));
      if (request === 'queue') print(t('cli.task.deliver.reconcileQueue', {}, locale));
      if (request === 'masked') print(t('cli.task.deliver.reconcileMasked', {}, locale));
      return 1;
    }
    const retry = shellCommand(['deckent', 'task', 'deliver', '--scope', request.scopeId, '--run', request.runId, '--task', request.taskId, ...(io.explicitLanguage ? ['--lang', locale] : [])]);
    const retryHint = t('cli.task.deliver.checkAgain', { retry }, locale);
    if (await ask({ title, body: [t('cli.task.deliver.check', {}, locale)], explicitDecision: true, options: yesNo(locale) }) !== 'yes') {
      if (active()) print(retryHint);
      return 1;
    }
    const result = await port.reconcile(request);
    if (result.state === 'completed') return printDelivery(result, result.application === 'working-tree', io);
    if (result.state === 'remaining') {
      const part = { ...target }; delete part.recovery;
      return deliverTask(port, { ...part, retry: request, candidateCommandId: result.candidateCommandId }, io);
    }
    if (result.state === 'unpublished') {
      print(t('cli.task.deliver.unpublished', { command: request.commandId }, locale));
      print(t('cli.task.deliver.retryWindow', {}, locale));
    } else if (result.state === 'unknown') {
      const expected = result.expected;
      print(result.publisherBusy ? t('cli.task.deliver.publisherBusy', {}, locale) : t('cli.task.deliver.unknown', {}, locale));
      if (expected) print(t('cli.task.deliver.referenceCheck', { scope: request.scopeId, run: request.runId,
        repo: expected.repo, ref: expected.ref, commit: expected.commit }, locale));
      print(retryHint);
    } else print(result.state === 'actor' ? t('cli.task.deliver.otherActor', {}, locale) : t('cli.task.deliver.missing', {}, locale));
    return 1;
  }
  if (target.unavailableId) {
    print(t('cli.task.deliver.unavailableId', {}, locale));
    return 1;
  }
  if (target.delivered?.application === 'working-tree') {
    print(t('cli.task.integration.written', {}, locale));
    print(t('cli.task.deliver.receipt', { delivery: target.delivered.commandId }, locale));
    return;
  }
  if (target.setAside) {
    if (!port.dismiss) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    const restored = await ask({ title: t('cli.task.deliver.restore', { task: target.taskId }, locale), explicitDecision: true,
      body: [t('cli.task.menu.runLine', { scope: target.scopeId, run: target.runId }, locale)], options: yesNo(locale) });
    if (restored !== 'yes') return 1;
    await port.dismiss(target, 'restore');
    print(t('cli.task.deliver.restored', { task: target.taskId }, locale));
  }
  // Owner 373: the service records that this person is asked before any card of this part; a part the job's permit is delivering has none.
  const answered = await port.ask(target, 'person');
  if (answered.state !== 'asked') { print(answered.state === 'delivered' ? t('terminal.permit.partDelivered', { title: target.title }, locale) : answered.after ? permitBehindText(answered.after, false, locale) : t('terminal.permit.delivering', { title: target.title }, locale)); return answered.state === 'delivered' ? undefined : 1; }
  const { asked } = answered; permitted = asked.permit === true;
  /** The person's no to a part of a job with a permit: its waiting ticket leaves the queue, so the parts behind it go on (after a no on its card the service already took it out). */
  const declined = async (card?: TargetQueueView | DeliveryCard) => {
    const result = card ? await port.decline?.(target, card).catch(() => undefined) : asked.permit && port.decline ? await port.decline(target) : 'none';
    if (!result) print(t('terminal.delivery.noFailed', { title: target.title }, locale));
    else if (result === 'delivered') print(t('terminal.permit.partDelivered', { title: target.title }, locale));
    else if (result === 'published') print(t('terminal.permit.published', { title: target.title }, locale));
    else if (card && !('commandId' in card) && result === 'none') print(t('terminal.delivery.noSaved', { title: target.title }, locale));
    else if (card || result !== 'none') print(result === 'started' ? t('terminal.permit.started', { title: target.title }, locale) : result === 'dropped' ? t('terminal.permit.declined', { title: target.title }, locale) : t('terminal.permit.unqueued', { title: target.title }, locale));
    return result !== 'none';
  };
  const prepare = async (card: DeliveryCard, question: CliCardRequest) => {
    const since = performance.now(), choice = await ask(question);
    if (io.decisionTtlMs === undefined || !answerRanOut(since, io.decisionTtlMs)) {
      if (choice === 'yes') return deliverByQueue(port.queue!, card, { ...io, ask }, asked.permit ? declined : undefined);
      if (choice === 'no') { await declined(card); return 1 as const; }
    }
    print(t('cli.task.menu.deliver.left', {}, locale)); return 1 as const;
  };
  let delivered = target.delivered, preview: DeliveryCard;
  if (delivered) {
    if (delivered.application === 'reference-only') printDelivery(delivered, false, io);
    else print(t('cli.task.deliver.receipt', { delivery: delivered.commandId }, locale));
    if (!port.previewDelivered) return;
    preview = askedCard(await port.previewDelivered(target), asked);
    if (delivered.application === undefined) printDelivery(delivered, Boolean(preview.workingTree), io, false);
  } else if (asked.commandId && port.queue) {
    const ticket = await port.queue.inspect(target.scopeId, asked.commandId);
    if (!ticket) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
    if (asked.reason) print(permitHeldText(asked.reason, locale));
    if (asked.after) print(permitBehindText(asked.after, true, locale));
    return confirmTicket(port.queue, target.scopeId, ticket, { ...io, ask }, asked.permit ? declined : undefined);
  } else {
    try { preview = askedCard(await port.preview(target), asked); }
    catch (error) {
      const stored = await port.patchOnly?.(target).then(patch => askedCard(patch, asked), () => undefined);
      if (stored) {
        const queue = port.queue;
        // A moved base can open a fresh request for a ticket. Its eventual publication and adoption have their own cards.
        if (queue?.currentRequest && !stored.workingTree && isCodedError(error, 'PATCH_BASE_ADVANCED')) {
          const request = await queue.currentRequest(target).catch(() => undefined);
          if (request && await queue.runsAgain?.(target).catch(() => undefined) === false) print(t('terminal.delivery.nextNoRerun', {}, locale)); // a new ticket would end the same way
          else if (request) {
            const card = { ...stored, queueTarget: request.target, ...(request.reattempt ? { reattempt: true as const } : {}) };
            const patch = previewCard(card, locale);
            const question: CliCardRequest = { ...patch, title: t('cli.task.deliver.reprepare', { target: request.target }, locale),
              body: [...permitCarriesText(asked.carries, locale), t('cli.task.deliver.identity', { scope: stored.identity.scopeId, run: stored.identity.runId, task: stored.identity.taskId,
                attempt: stored.identity.attemptId, generation: stored.identity.generation }, locale), ErrorRegistry.createError('PATCH_BASE_ADVANCED', { locale }).message,
                ...(request.reattempt ? [t('terminal.delivery.reattempt', {}, locale)] : [])],
            };
            return prepare(card, question);
          }
        }
        // Showing the retained patch is optional. A missing terminal witness must not hide the preview refusal.
        await ask(storedPatchCard(stored, locale, error)).catch(() => undefined);
      }
      throw error;
    }
    if (preview.permissionTarget && (preview.workingTree || preview.queueTarget)) {
      print(t('terminal.delivery.allowNext', { ref: preview.permissionTarget }, locale));
      if (preview.queueTarget) return 1;
    }
    if (preview.queueTarget && !port.queue) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
    if (preview.queueTarget) return prepare(preview, previewCard(preview, locale));
    const expires = io.decisionTtlMs === undefined ? Infinity : performance.now() + io.decisionTtlMs;
    const fresh = () => performance.now() < expires;
    const choice = await ask(previewCard(preview, locale));
    if (choice !== 'yes' || !fresh()) { if (choice !== 'no' || !await declined()) print(t('cli.task.menu.deliver.left', {}, locale)); return 1; }
    await port.checkFresh?.(preview);
    if (!active() || !fresh()) return 1;
    const ids = { candidate: preview.target.candidateCommandId ?? `cli-candidate-${randomUUID()}`, delivery: preview.target.retry?.commandId ?? `cli-delivery-${randomUUID()}` };
    print(t('cli.task.deliver.sending', { ...ids, attempt: preview.identity.attemptId }, locale));
    let accepted: EffectConfirmationView | undefined;
    try {
      delivered = await submitDelivery(port, preview, ids, { active, fresh, ask: answer, answered: view => { accepted = view; },
        permission: async (path, before, after, command) => await ask({ ...directoryPermissionCard(path, before, after, locale, command), explicitDecision: true }) === 'yes' });
    } catch (error) {
      const params = { ...ids, scope: target.scopeId, run: target.runId, task: target.taskId };
      if (accepted) {
        const command = deliveryReconciliationCommand(io, preview.identity, ids);
        const guidance = command ? t('cli.task.deliver.reconcileBelow', {}, locale) : t('cli.task.deliver.reconcileMasked', {}, locale);
        print(`${t('cli.task.deliver.uncertain', params, locale)} ${guidance}`);
        if (command) print(command);
      } else print(t('cli.task.deliver.stopped', params, locale));
      throw error;
    }
    const files = delivered.application ? delivered.application === 'working-tree' : Boolean(preview.workingTree);
    printDelivery(delivered, files, io);
    if (files) {
      if (accepted?.files.length) print(accepted.files.join('\n'));
      return;
    }
  }
  if (preview.workingTree) return;
  if (!preview.adoptionTargets.length) {
    const ref = preview.permissionTarget;
    print(t('terminal.delivery.adoptNone', {}, locale));
    if (!ref || !port.allowTarget || !port.previewDelivered) return;
    const result = await requestTargetPermission(port.allowTarget, ref, target.scopeId, locale, async card => await ask(card) === 'yes', delivered.ref);
    print(result.note);
    if (!result.allowed) return;
    preview = askedCard(await port.previewDelivered(recordedDelivery(target, delivered)), asked);
    if (!preview.adoptionTargets.includes(ref)) return 1;
  }
  const targetRef = await ask({ title: t('cli.task.menu.adopt.title', { commit: delivered.commit.slice(0, 12) }, locale), body: [t('cli.task.menu.adopt.body', {}, locale)],
    options: [...preview.adoptionTargets.map(ref => ({ id: `ref:${ref}`, label: ref })), { id: 'no', label: t('cli.task.menu.adopt.later', {}, locale), key: 'n' }] });
  if (!targetRef?.startsWith('ref:')) { print(t('cli.task.menu.adopt.left', { command: delivered.commandId }, locale)); return; }
  let verificationRunId: string | undefined, listedKind: string | undefined;
  if (preview.verification) {
    // The heading's kind (the one the list was read for) is the kind the first adoption send carries; a capped search says so, never "none exists".
    const { kind, runs, capped, templateInput, preferred } = await port.verificationRuns(preview, delivered.commandId); listedKind = kind;
    const how = verificationStep(preview.identity, delivered.commandId, templateInput === 'missing', locale);
    const options = [...runs.map(run => ({ id: `run:${run.runId}`, label: t('cli.task.menu.adopt.verifyRow', { run: run.runId, task: run.taskId }, locale) })),
      ...(preview.verification.required ? [] : [{ id: 'none', label: t('cli.task.menu.adopt.withoutVerification', {}, locale) }])];
    if (!options.length) {
      if (templateInput !== 'missing') print(capped ? t('cli.task.menu.adopt.noVerificationCapped', { command: delivered.commandId, kind, count: capped }, locale)
        : t('cli.task.menu.adopt.noVerification', { command: delivered.commandId, kind }, locale));
      print(how); return 1;
    }
    const picked = await ask({ title: t('cli.task.menu.adopt.verifyTitle', { kind }, locale), body: [
      ...(!runs.length || templateInput ? [how] : []), ...(capped ? [t('terminal.delivery.verifyCapped', { kind, count: capped }, locale)] : [])], exactBody: true, options, ...(preferred ? { initial: `run:${preferred}` } : {}) });
    verificationChoice = options.find(option => option.id === picked)?.label;
    if (!picked || !verificationChoice) { print(t('cli.task.menu.adopt.left', { command: delivered.commandId }, locale)); return 1; }
    if (picked.startsWith('run:')) verificationRunId = picked.slice(4);
  }
  const adoption = `cli-adopt-${randomUUID()}`;
  print(t('cli.task.deliver.adoptionCommand', { adoption, delivery: delivered.commandId }, locale));
  const adopted = await port.adopt(preview, delivered, targetRef.slice(4), adoption, answer, verificationRunId,
    verificationRunId === undefined ? undefined : { kind: listedKind });
  print(t('cli.task.menu.adopt.done', { target: adopted.targetRef, from: adopted.fromCommit.slice(0, 12), to: adopted.toCommit.slice(0, 12),
    verification: adopted.verifiedBy ? t('cli.task.menu.adopt.verifiedBy', { run: adopted.verifiedBy }, locale) : t('cli.task.menu.adopt.notVerified', {}, locale),
    command: adopted.commandId }, locale));
}

function printDelivery(outcome: DeliveryOutcome, workingTree: boolean, { locale, print }: TaskDeliveryIo, receipt = true): void {
  print(workingTree ? t('cli.task.integration.written', {}, locale) : t('cli.task.integration.delivered', { ref: outcome.ref, commit: outcome.commit }, locale));
  if (outcome.setAside?.length) print(t('cli.task.integration.setAside', { files: outcome.setAside.join(', ') }, locale));
  if (receipt) print(t('cli.task.deliver.receipt', { delivery: outcome.commandId }, locale));
}

function storedPatchCard(preview: DeliveryCard, locale: Locale, error: unknown): CliCardRequest {
  const card = previewCard(preview, locale);
  return { title: t('terminal.delivery.patchChanged', { count: preview.files.length, added: preview.added, removed: preview.removed }, locale),
    body: [...(isCodedError(error, 'PATCH_CONFLICT') ? [ErrorRegistry.createError('PATCH_CONFLICT', { locale }).message] : []), ...preview.files.map(file => file.path), ...(card.diffBody ?? [])], options: [{ id: 'close', label: t('cli.task.menu.action.exit', {}, locale) }] };
}

async function deliverByQueue(queue: NonNullable<TerminalDeliveryPort['queue']>, preview: DeliveryCard, io: TaskDeliveryIo, declined?: (card: TargetQueueView) => Promise<boolean>) {
  const { locale, print, active } = io, { scopeId } = preview.target, commandId = `cli-queue-${randomUUID()}`;
  print(t('cli.task.deliver.queueCommand', { scope: scopeId, command: commandId }, locale));
  const expected = { identity: preview.identity, target: preview.queueTarget!, reattempt: Boolean(preview.reattempt) };
  const ticket = await queue.prepareCurrent(preview.target, commandId, { expected, active });
  if (ticket.commandId !== commandId) print(t('cli.task.deliver.queueCommand', { scope: scopeId, command: ticket.commandId }, locale)); // the delivery already had this open ticket
  return confirmTicket(queue, scopeId, ticket, io, declined, expected);
}
/** One ticket's status and its exact batch cards; the service already prepared it (a job with a permit) or this person just did. */
async function confirmTicket(queue: NonNullable<TerminalDeliveryPort['queue']>, scopeId: string, view: TargetQueueView, { locale, ask, print }: TaskDeliveryIo, declined?: (card: TargetQueueView) => Promise<boolean>, expected?: Parameters<typeof ticketOf>[2]) {
  const { commandId } = view, status = async (view: TargetQueueView) => print([...ticketSummaryBlock(queue.summary ? await queue.summary(view) : undefined, undefined, locale),
    renderQueueStatus(view, locale)].join('\n'));
  const delivered = (view: TargetQueueView) => view.state === 'settled' && (view.outcome === 'adopted' || view.outcome === 're-prepared+adopted');
  await status(view);
  if (view.state !== 'awaiting-confirmation') return delivered(view) ? undefined : 1 as const;
  let answer: EffectAnswer | undefined, execution;
  try { execution = await queue.confirm(scopeId, view.commandId, async (consent, summaries) => answer = answerOf(await ask(queueConsentCard(consent, locale, summaries)))); }
  catch (error) {
    if (answer === 'no' && declined) { await declined(view); return 1 as const; }
    if (isCodedError(error, 'DELIVERY_CONFIRMATION_DECLINED')) { // no permit: the no leaves the ticket as it is, but it may have stopped while the card was open
      const left = await leftTicket({ inspect: (...of) => queue.inspect(...of) }, scopeId, commandId), params = { scope: scopeId, run: view.identity.runId, task: view.identity.taskId };
      if (typeof left === 'object') { print(t('terminal.permit.noEnded', {}, locale)); await status(left); } else print(left === 'unread' ? t('cli.permit.noUnread', params, locale) : t('cli.permit.noRecorded', params, locale));
      return 1 as const;
    }
    if (answer === 'closed') { // nothing was sent: how the part stands comes only from a read made now
      const left = await leftTicket(queue, scopeId, commandId); if (typeof left === 'object') await status(left); else print(permitLeftText(view.identity, left, locale)); return 1 as const;
    }
    if (['QUEUE_CONFLICT', 'QUEUE_TARGET_BUSY', 'QUEUE_CONFIRMATION_REQUIRED'].some(code => isCodedError(error, code))) print([...answer === 'yes' ? [t('terminal.permit.yesLost', {}, locale)] : [], t('cli.permit.stale', {}, locale)].join(' '));
    throw error;
  }
  print(renderQueueExecution(execution, locale));
  const after = await queue.inspect(scopeId, view.commandId);
  if (after) {
    if (expected && !ticketOf(after, commandId, expected)) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
    await status(after);
  }
  return after && delivered(after) ? undefined : 1 as const;
}
